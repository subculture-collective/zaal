package extract

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	readability "codeberg.org/readeck/go-readability/v2"
	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"

	"github.com/subculture-collective/zaal/control/preview"
)

const maxBytes = 1 << 20

// get bounds every read after decompression. Keep network errors and signed
// URLs out of results. Optional sources may fail independently.
func (e *Extractor) get(ctx context.Context, target, apiKey string) ([]byte, *url.URL) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
	if err != nil {
		return nil, nil
	}
	if apiKey != "" {
		req.Header.Set("X-Goog-Api-Key", apiKey)
	}
	resp, err := e.client.Do(req)
	if err != nil {
		return nil, nil
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return nil, nil
	}
	contentType := resp.Header.Get("Content-Type")
	media, _, _ := mime.ParseMediaType(contentType)
	switch media {
	case "text/html", "application/xhtml+xml", "application/json", "application/json+oembed", "text/json", "text/plain":
	default:
		return nil, nil
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBytes))
	if err != nil {
		return nil, nil
	}
	if media == "text/html" || media == "application/xhtml+xml" {
		reader, err := charset.NewReader(bytes.NewReader(body), contentType)
		if err != nil {
			return nil, nil
		}
		body, err = io.ReadAll(io.LimitReader(reader, maxBytes))
		if err != nil {
			return nil, nil
		}
	}
	return body, resp.Request.URL
}

// Video reads the clip room's four supported kinds without requesting captions.
// YouTube oEmbed has no length, so also check the watch page for a duration.
func (e *Extractor) Video(ctx context.Context, raw string) (Metadata, error) {
	u, err := preview.ParseURL(raw)
	if err != nil {
		return Metadata{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	m := Metadata{Kind: e.kind(u)}
	switch m.Kind {
	case "zaal_clip", "zaal_recording":
		return e.local(ctx, u, m)
	case "youtube":
		e.oembed(ctx, u, &m)
	case "twitch_clip":
	default:
		return m, errUnavailable
	}
	e.page(ctx, u, &m)
	if m.Title == "" && m.DurationSeconds == nil {
		return m, errUnavailable
	}
	return m, nil
}

var lengthSeconds = regexp.MustCompile(`"lengthSeconds"\s*:\s*"([0-9]+)"`)

func videoDuration(data []byte) *int {
	seconds := func(raw string) *int {
		n, err := strconv.ParseInt(raw, 10, 32)
		if err != nil || n <= 0 {
			return nil
		}
		value := int(n)
		return &value
	}
	if match := lengthSeconds.FindSubmatch(data); match != nil {
		return seconds(string(match[1]))
	}
	z := html.NewTokenizer(bytes.NewReader(data))
	for {
		switch z.Next() {
		case html.ErrorToken:
			return nil
		case html.StartTagToken, html.SelfClosingTagToken:
			tag := z.Token()
			if tag.Data != "meta" {
				continue
			}
			var property, content string
			for _, attr := range tag.Attr {
				switch attr.Key {
				case "property", "name":
					property = attr.Val
				case "content":
					content = attr.Val
				}
			}
			if property == "video:duration" || property == "og:video:duration" {
				return seconds(content)
			}
		}
	}
}

func (e *Extractor) page(ctx context.Context, u *url.URL, m *Metadata) {
	data, final := e.get(ctx, u.String(), "")
	if final == nil {
		return
	}
	title, description, image := preview.PageMetadata(bytes.NewReader(data))
	m.Title, m.Description = cmp.Or(m.Title, title), cmp.Or(m.Description, description)
	if m.DurationSeconds == nil && (m.Kind == "youtube" || m.Kind == "twitch_clip") {
		m.DurationSeconds = videoDuration(data)
	}
	m.Publisher = cmp.Or(m.Publisher, final.Hostname())
	m.Thumbnail = cmp.Or(m.Thumbnail, thumbnail(final, image))
	if m.Kind != "article" {
		return
	}
	parser := readability.NewParser()
	parser.MaxElemsToParse = 20000
	a, err := parser.Parse(bytes.NewReader(data), final)
	if err != nil {
		return
	}
	m.Title = cmp.Or(m.Title, a.Title())
	m.Description = cmp.Or(m.Description, a.Excerpt())
	m.Publisher = cmp.Or(a.SiteName(), m.Publisher)
	m.Author = a.Byline()
	if published, err := a.PublishedTime(); err == nil {
		m.PublishedAt = &published
	}
	var text strings.Builder
	if a.RenderText(&text) == nil {
		m.Text = strings.TrimSpace(text.String())
	}
}

func thumbnail(base *url.URL, ref string) string {
	if ref == "" {
		return ""
	}
	u, err := base.Parse(ref)
	if err != nil {
		return ""
	}
	if _, err := preview.ParseURL(u.String()); err != nil {
		return ""
	}
	return u.String()
}

func (e *Extractor) oembed(ctx context.Context, u *url.URL, m *Metadata) {
	endpoint := "https://www.youtube.com/oembed"
	switch m.Kind {
	case "twitter":
		endpoint = "https://publish.twitter.com/oembed"
	case "reddit":
		endpoint = "https://www.reddit.com/oembed"
	case "tiktok":
		endpoint = "https://www.tiktok.com/oembed"
	}
	data, _ := e.get(ctx, endpoint+"?format=json&url="+url.QueryEscape(u.String()), "")
	var card struct {
		Title, HTML string
		Author      string `json:"author_name"`
		Provider    string `json:"provider_name"`
		Thumbnail   string `json:"thumbnail_url"`
	}
	if json.Unmarshal(data, &card) != nil {
		return
	}
	m.Title = strings.TrimSpace(card.Title)
	m.Author = card.Author
	m.Publisher = cmp.Or(card.Provider, u.Hostname())
	m.Thumbnail = thumbnail(u, card.Thumbnail)
	switch m.Kind {
	case "twitter", "reddit", "tiktok":
		m.Text = cmp.Or(postText(card.HTML), m.Title)
		m.Title = cmp.Or(m.Title, m.Text)
		m.Description = m.Text
	}
}

// Only take text from the embed's blockquote. Never return scripts or frames.
func postText(fragment string) string {
	z := html.NewTokenizer(strings.NewReader(fragment))
	var parts []string
	inside := false
	for {
		switch z.Next() {
		case html.ErrorToken:
			return strings.Join(parts, " ")
		case html.StartTagToken:
			name, _ := z.TagName()
			switch string(name) {
			case "blockquote":
				inside = true
			case "script", "style", "iframe":
				z.Next()
			}
		case html.EndTagToken:
			name, _ := z.TagName()
			if string(name) == "blockquote" {
				return strings.Join(parts, " ")
			}
		case html.TextToken:
			if inside {
				parts = append(parts, strings.Fields(string(z.Text()))...)
			}
		}
	}
}
