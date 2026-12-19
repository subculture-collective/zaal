// Package extract reads plain text and metadata for a deck or clip room link.
// It neither writes the result nor submits it to a model.
package extract

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/internal/watchurl"
	"github.com/subculture-collective/zaal/control/preview"
)

// Metadata describes one item. Thumbnail is an untrusted URL, never media bytes.
// Text holds the article body, post text or captions when available.
type Metadata struct {
	Kind, Title, Description, Text string
	Publisher, Author, Thumbnail   string
	PublishedAt                    *time.Time
	DurationSeconds                *int
}

// Extractor shares the deployment's public origin, database and fetch policy.
type Extractor struct {
	db         *pgxpool.Pool
	origin     *url.URL
	client     *http.Client
	youtubeKey string
}

// New uses the same publicURL as controld. An empty youtubeKey disables the
// YouTube Data API and caption lookup.
func New(db *pgxpool.Pool, publicURL, youtubeKey string) (*Extractor, error) {
	origin, err := preview.ParseURL(publicURL)
	if err != nil {
		return nil, fmt.Errorf("deck origin: %w", err)
	}
	client := preview.PublicClient()
	redirect := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		// Never forward the Data API key, even to another public host.
		if via[0].Header.Get("X-Goog-Api-Key") != "" {
			return http.ErrUseLastResponse
		}
		return redirect(req, via)
	}
	return &Extractor{db: db, origin: origin, client: client, youtubeKey: youtubeKey}, nil
}

// Detect classifies a link without fetching it or checking its availability.
func (e *Extractor) Detect(raw string) (string, error) {
	u, err := preview.ParseURL(raw)
	if err != nil {
		return "", err
	}
	return e.kind(u), nil
}

func originPort(u *url.URL) string {
	if u.Scheme == "https" {
		return cmp.Or(u.Port(), "443")
	}
	return cmp.Or(u.Port(), "80")
}

func (e *Extractor) kind(u *url.URL) string {
	q := u.Query()
	if u.Scheme == e.origin.Scheme && strings.EqualFold(u.Hostname(), e.origin.Hostname()) && originPort(u) == originPort(e.origin) {
		if localClipID(u) != "" {
			return "zaal_clip"
		}
		if watch, ok := watchurl.Query(u); ok && watch.Has("recording") {
			return "zaal_recording"
		}
	}
	switch strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.") {
	case "youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com":
		if strings.HasPrefix(u.Path, "/shorts/") {
			return "youtube_short"
		}
		if u.Path == "/playlist" || (q.Has("list") && !q.Has("v") && (u.Path == "/watch" || u.Path == "/")) {
			return "youtube_playlist"
		}
		return "youtube"
	case "youtu.be":
		return "youtube"
	case "clips.twitch.tv":
		return "twitch_clip"
	case "twitch.tv", "m.twitch.tv":
		if strings.Contains(u.Path, "/clip/") {
			return "twitch_clip"
		}
		if strings.HasPrefix(u.Path, "/videos/") {
			return "twitch_vod"
		}
	case "twitter.com", "mobile.twitter.com", "x.com", "mobile.x.com":
		return "twitter"
	case "tiktok.com", "vm.tiktok.com", "vt.tiktok.com":
		return "tiktok"
	case "instagram.com", "m.instagram.com", "instagr.am":
		return "instagram"
	case "reddit.com", "old.reddit.com", "new.reddit.com", "np.reddit.com", "m.reddit.com", "i.reddit.com", "sh.reddit.com", "amp.reddit.com", "redd.it", "v.redd.it":
		return "reddit"
	}
	return "article"
}

// localClipID accepts both the current path address and the old query address.
// The router redirects the old form, while the extractor keeps it for submitted links.
func localClipID(u *url.URL) string {
	if u.Path == "/clip.html" {
		return u.Query().Get("id")
	}
	if strings.HasPrefix(u.Path, "/clips/") {
		id := strings.TrimPrefix(u.Path, "/clips/")
		if id != "" && !strings.Contains(id, "/") {
			return id
		}
	}
	return ""
}

var errUnavailable = errors.New("no link metadata available")

// Extract reads a single item. On lookup failure the caller can keep its kind
// and original link. The caller controls scheduling and concurrency.
func (e *Extractor) Extract(ctx context.Context, raw string) (Metadata, error) {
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
	case "youtube", "youtube_short", "youtube_playlist", "twitter", "tiktok", "reddit":
		e.oembed(ctx, u, &m)
		if e.youtubeKey != "" && (m.Kind == "youtube" || m.Kind == "youtube_short") {
			e.youtube(ctx, u, &m)
		}
	}
	if m.Title == "" && m.Text == "" {
		e.page(ctx, u, &m)
	}
	if m.Title == "" && m.Text == "" && m.Description == "" {
		return m, cmp.Or(ctx.Err(), errUnavailable)
	}
	return m, nil
}

func (e *Extractor) local(ctx context.Context, u *url.URL, m Metadata) (Metadata, error) {
	if e.db == nil {
		return m, errUnavailable
	}
	var err error
	if m.Kind == "zaal_clip" {
		id := localClipID(u)
		err = e.db.QueryRow(ctx, `SELECT c.title, c.broadcast, u.name, c.created_at,
			ceil(c.duration_ms / 1000.0)::int
			FROM clips c JOIN users u ON u.id = c.user_id
			WHERE c.id=$1 AND c.hidden_at IS NULL AND c.deleted_at IS NULL AND c.gone_at IS NULL`,
			id).Scan(&m.Title, &m.Publisher, &m.Author, &m.PublishedAt, &m.DurationSeconds)
		if err == nil {
			m.Title = cmp.Or(m.Title, "Clip by "+m.Author)
			m.Thumbnail = "/api/clips/" + url.PathEscape(id) + "/poster.jpg"
		}
	} else {
		q, _ := watchurl.Query(u)
		err = e.db.QueryRow(ctx, `SELECT coalesce(nullif(title,''), 'Recording of ' || broadcast), broadcast
			FROM recording_stats WHERE broadcast=$1 AND recording=$2`,
			q.Get("broadcast"), q.Get("recording")).Scan(&m.Title, &m.Publisher)
		if err == nil {
			m.Thumbnail = "/api/vods/" + url.PathEscape(m.Publisher) + "/" + url.PathEscape(q.Get("recording")) + "/poster.jpg"
		}
	}
	if err != nil {
		return Metadata{Kind: m.Kind}, fmt.Errorf("read %s: %w", m.Kind, err)
	}
	return m, nil
}
