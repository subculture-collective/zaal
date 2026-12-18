package extract

import (
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/subculture-collective/zaal/control/preview"
)

const videosAPI = "https://www.googleapis.com/youtube/v3/videos?"

var videoID = regexp.MustCompile(`^[a-zA-Z0-9_-]{11}$`)

func (e *Extractor) youtube(ctx context.Context, u *url.URL, m *Metadata) {
	id := u.Query().Get("v")
	path := strings.Split(strings.Trim(u.Path, "/"), "/")
	switch {
	case strings.EqualFold(u.Hostname(), "youtu.be"):
		id = path[0]
	case len(path) == 2 && (path[0] == "shorts" || path[0] == "embed" || path[0] == "live"):
		id = path[1]
	}
	if !videoID.MatchString(id) {
		return
	}

	data, _ := e.get(ctx, videosAPI+"part=snippet,contentDetails&id="+id, e.youtubeKey)
	var videos struct {
		Items []struct {
			Snippet struct {
				Title, Description, ChannelTitle string
				PublishedAt                      *time.Time
				Thumbnails                       map[string]struct{ URL string }
			}
			ContentDetails struct{ Duration string }
		}
	}
	if json.Unmarshal(data, &videos) == nil && len(videos.Items) > 0 {
		item := videos.Items[0]
		s := item.Snippet
		m.Title = cmp.Or(s.Title, m.Title)
		m.Description = s.Description
		m.Publisher = cmp.Or(s.ChannelTitle, m.Publisher)
		m.PublishedAt = s.PublishedAt
		for _, size := range []string{"maxres", "high", "default"} {
			if image := thumbnail(u, s.Thumbnails[size].URL); image != "" {
				m.Thumbnail = image
				break
			}
		}
		if clock, ok := strings.CutPrefix(item.ContentDetails.Duration, "PT"); ok {
			if d, err := time.ParseDuration(strings.ToLower(clock)); err == nil && d > 0 && d/time.Second <= 1<<31-1 {
				seconds := int(d / time.Second)
				m.DurationSeconds = &seconds
			}
		}
	}
	m.Text = e.captions(ctx, id)
}

// Read the first public track advertised by the player. No OAuth, private
// caption download or key on the watch page or timed text requests.
func (e *Extractor) captions(ctx context.Context, id string) string {
	page, _ := e.get(ctx, "https://www.youtube.com/watch?v="+id, "")
	_, rest, ok := bytes.Cut(page, []byte(`"captionTracks":`))
	if !ok {
		return ""
	}
	var tracks []struct{ BaseURL string }
	if json.NewDecoder(bytes.NewReader(rest)).Decode(&tracks) != nil || len(tracks) == 0 {
		return ""
	}
	u, err := preview.ParseURL(tracks[0].BaseURL)
	if err != nil || u.Scheme != "https" || u.Host != "www.youtube.com" || u.Path != "/api/timedtext" {
		return ""
	}
	q := u.Query()
	q.Set("fmt", "json3")
	u.RawQuery = q.Encode()
	data, _ := e.get(ctx, u.String(), "")
	var track struct {
		Events []struct{ Segs []struct{ UTF8 string } }
	}
	if json.Unmarshal(data, &track) != nil {
		return ""
	}
	var text strings.Builder
	for _, event := range track.Events {
		for _, segment := range event.Segs {
			text.WriteString(segment.UTF8)
		}
		text.WriteByte(' ')
	}
	runes := []rune(strings.Join(strings.Fields(text.String()), " "))
	return string(runes[:min(8000, len(runes))])
}
