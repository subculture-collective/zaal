// Package still keeps two recent live previews per broadcast in memory.
package still

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/internal/frame"
)

type image struct {
	path string
	at   time.Time
	data []byte
}
type stream struct {
	started, next time.Time
	busy          bool
	src           source
	images        [2]image
}

type Worker struct {
	template string
	mu       sync.Mutex
	streams  map[string]*stream
	slots    chan struct{}
}

func New(template string) (*Worker, error) {
	if !local(template) {
		return nil, errors.New("STILL_HLS_URL must be a loopback HTTP URL ending in /{broadcast}/index.m3u8")
	}
	return &Worker{template: template, streams: make(map[string]*stream), slots: make(chan struct{}, 2)}, nil
}

func (w *Worker) Run(ctx context.Context, d *directory.Directory) {
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	for {
		live, err := d.Live(ctx)
		if err == nil {
			w.syncLive(ctx, live, time.Now())
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (w *Worker) syncLive(ctx context.Context, live []directory.Channel, now time.Time) {
	w.mu.Lock()
	defer w.mu.Unlock()
	active := make(map[string]*stream, len(live))
	for _, c := range live {
		id := c.Broadcast
		if !relative.MatchString(id) || strings.Contains(id, "/") {
			continue
		}
		s := w.streams[id]
		if s == nil || s.started != c.StartedAt {
			s = &stream{started: c.StartedAt}
		}
		active[id] = s
		if s.busy || now.Before(s.next) {
			continue
		}
		s.busy = true
		go w.capture(ctx, id, s)
	}
	w.streams = active
}

func (w *Worker) capture(ctx context.Context, id string, s *stream) {
	select {
	case w.slots <- struct{}{}:
	case <-ctx.Done():
		return
	}
	defer func() { <-w.slots }()
	w.mu.Lock()
	active := w.streams[id] == s
	w.mu.Unlock()
	if !active {
		return
	}
	now := time.Now()
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	jpeg, err := s.src.grab(ctx, strings.Replace(w.template, "{broadcast}", id, 1), frame.JPEG)
	w.mu.Lock()
	defer w.mu.Unlock()
	s.finish(id, now, jpeg, err)
}

func (s *stream) finish(id string, now time.Time, jpeg []byte, err error) {
	s.busy = false
	s.next = now.Add(30 * time.Second)
	if errors.Is(err, missing) {
		s.next = now.Add(5 * time.Second)
	}
	if len(jpeg) > 0 {
		path := fmt.Sprintf("/api/stills/%s/%d.jpg", id, now.UnixMilli())
		s.images = [2]image{{path, now, jpeg}, s.images[0]}
	}
}

func (w *Worker) URL(id string, started time.Time) string {
	w.mu.Lock()
	defer w.mu.Unlock()
	if s := w.streams[id]; s != nil && s.started == started && time.Since(s.images[0].at) < time.Minute {
		return s.images[0].path
	}
	return ""
}

func (w *Worker) lookup(path string) []byte {
	id, _, _ := strings.Cut(strings.TrimPrefix(path, "/api/stills/"), "/")
	w.mu.Lock()
	defer w.mu.Unlock()
	if s := w.streams[id]; s != nil {
		for _, im := range s.images {
			if im.path == path && time.Since(im.at) < time.Minute {
				return im.data
			}
		}
	}
	return nil
}

func (w *Worker) ServeHTTP(rw http.ResponseWriter, r *http.Request) {
	data := w.lookup(r.URL.EscapedPath())
	h := rw.Header()
	if len(data) == 0 || (r.Method != "GET" && r.Method != "HEAD") {
		h.Set("Cache-Control", "no-store")
		http.NotFound(rw, r)
		return
	}
	h.Set("Content-Type", "image/jpeg")
	h.Set("Cache-Control", "public, max-age=60")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	rw.Write(data)
}
