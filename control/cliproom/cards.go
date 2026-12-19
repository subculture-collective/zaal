package cliproom

import (
	"context"
	"net/url"
	"sync"
	"time"

	"github.com/subculture-collective/zaal/control/deck/extract"
	"github.com/subculture-collective/zaal/control/internal/watchurl"
)

type card struct {
	Title     string `json:"title"`
	Thumbnail string `json:"thumbnail,omitempty"`
	Seconds   int    `json:"seconds,omitempty"`
	expires   time.Time
}

// Cards keeps only display metadata in memory. A slow or unavailable provider
// must never delay chat, hold a database transaction or block desk controls.
type Cards struct {
	mu      sync.Mutex
	entries map[string]card
	jobs    chan string
}

func NewCards(ctx context.Context, reader *extract.Extractor, duration func(context.Context, string, string) time.Duration) *Cards {
	c := &Cards{entries: make(map[string]card), jobs: make(chan string, 200)}
	for range 4 {
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case raw := <-c.jobs:
					info := loadCard(ctx, reader, duration, raw)
					c.mu.Lock()
					c.entries[raw] = info
					c.mu.Unlock()
				}
			}
		}()
	}
	return c
}

func loadCard(ctx context.Context, reader *extract.Extractor, duration func(context.Context, string, string) time.Duration, raw string) card {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	m, err := reader.Video(ctx, raw)
	// Bound the oEmbed title too. A provider can send up to a MiB of JSON.
	title := []rune(m.Title)
	info := card{Title: string(title[:min(len(title), 200)]), Thumbnail: m.Thumbnail, expires: time.Now().Add(time.Hour)}
	if err != nil || m.Kind == "zaal_clip" || m.Kind == "zaal_recording" {
		info.expires = time.Now().Add(time.Minute)
	}
	if m.DurationSeconds != nil {
		info.Seconds = *m.DurationSeconds
	}
	if m.Kind == "zaal_recording" {
		u, _ := url.Parse(raw)
		q, _ := watchurl.Query(u)
		info.Seconds = int(duration(ctx, q.Get("broadcast"), q.Get("recording")).Round(time.Second) / time.Second)
	}
	return info
}

func (c *Cards) lookup(raw string) card {
	c.mu.Lock()
	defer c.mu.Unlock()
	if v, ok := c.entries[raw]; ok && (v.expires.IsZero() || time.Now().Before(v.expires)) {
		return v
	}
	if len(c.entries) >= 1024 {
		for key, v := range c.entries {
			if !v.expires.IsZero() {
				delete(c.entries, key)
				break
			}
		}
	}
	// A zero deadline marks a queued lookup. A full worker queue can wait
	// until the desk's next refresh.
	select {
	case c.jobs <- raw:
		c.entries[raw] = card{}
	default:
	}
	return card{}
}
