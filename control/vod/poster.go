package vod

import (
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/subculture-collective/zaal/control/internal/frame"
	"golang.org/x/sync/singleflight"
)

type posterCache struct {
	dir     string
	pending singleflight.Group
	slots   chan struct{}
}

func newPosterCache() posterCache {
	// systemd sets STATE_DIRECTORY for switch-tv-control. Keep development
	// posters out of the checkout when running controld directly.
	state := os.Getenv("STATE_DIRECTORY")
	if state == "" {
		base, err := os.UserCacheDir()
		if err != nil {
			return posterCache{}
		}
		state = filepath.Join(base, "switch-tv-control")
	}
	return posterCache{dir: filepath.Join(state, "posters"), slots: make(chan struct{}, 2)}
}

func recordingPosterURL(b, id string) string { return "/api/vods/" + b + "/" + id + "/poster.jpg" }

func missingPoster(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	http.NotFound(w, r)
}

func (h *Handler) poster(w http.ResponseWriter, r *http.Request) {
	b, id, err := pathParts(r)
	if err != nil || h.store == nil {
		missingPoster(w, r)
		return
	}
	if err = h.access(w.Header(), r, b, id); err != nil {
		missingPoster(w, r)
		return
	}
	if _, err = h.finishedIndex(r.Context(), b, id, sourceRendition); err != nil {
		missingPoster(w, r)
		return
	}
	h.posters.serve(w, r, filepath.Join("recordings", b, id+".jpg"), func(ctx context.Context) ([]byte, error) {
		return h.recordingPoster(ctx, b, id)
	})
}

func (c *Clips) poster(w http.ResponseWriter, r *http.Request) {
	if c.vod.store == nil || c.db == nil {
		missingPoster(w, r)
		return
	}
	clip, s, err := c.load(r.Context(), r.PathValue("id"))
	if err != nil || s.hidden || len(s.renditions[0].Parts) == 0 {
		missingPoster(w, r)
		return
	}
	if c.vod.now().Sub(s.checkedAt) > checkOnOpen {
		ok, err := c.check(r.Context(), clip.ID, clip.Broadcast, clip.Recording, s.renditions)
		if err != nil || !ok {
			missingPoster(w, r)
			return
		}
	}
	c.vod.posters.serve(w, r, filepath.Join("clips", clip.ID+".jpg"), func(ctx context.Context) ([]byte, error) {
		return c.vod.decodePoster(ctx, clip.Broadcast, clip.Recording, s.renditions, true)
	})
}

func (h *Handler) recordingPoster(ctx context.Context, b, id string) ([]byte, error) {
	names, err := h.folders(ctx, h.prefix+b+"/"+id+"/")
	if err != nil {
		return nil, err
	}
	var videos []clipRendition
	for _, name := range names {
		if !renditionName.MatchString(name) {
			continue
		}
		index, err := h.finishedIndex(ctx, b, id, name)
		if err != nil || index.Kind != "video" {
			continue
		}
		s := posterSegment(index.Segments)
		if !segmentName.MatchString(s.Init) {
			continue
		}
		track, err := h.initTrack(ctx, b, id, name, s.Init)
		if err != nil {
			continue
		}
		videos = append(videos, clipRendition{Name: name, Kind: "video", Height: track.height, Parts: []part{{URI: s.URI, Init: s.Init}}})
	}
	return h.decodePoster(ctx, b, id, videos, false)
}

func posterSegment(segments []Segment) Segment {
	var end float64
	for i, s := range segments {
		end += seconds(segments, i)
		if end > 10 {
			return s
		}
	}
	return segments[0]
}

func (h *Handler) decodePoster(ctx context.Context, b, id string, videos []clipRendition, clip bool) ([]byte, error) {
	var best clipRendition
	for _, v := range videos {
		if v.Kind != "video" || len(v.Parts) == 0 || !renditionName.MatchString(v.Name) {
			continue
		}
		if (v.Height >= 360 && (best.Height < 360 || v.Height < best.Height)) || (best.Height < 360 && v.Name == sourceRendition) {
			best = v
		}
	}
	if len(best.Parts) == 0 {
		return nil, errors.New("no video")
	}
	p := best.Parts[0]
	if !segmentName.MatchString(p.Init) || !segmentName.MatchString(p.URI) {
		return nil, errors.New("invalid poster part")
	}
	base := h.prefix + b + "/" + id + "/" + best.Name + "/"
	init, _, err := h.store.ReadAll(ctx, base+p.Init, initLimit)
	if err != nil {
		return nil, err
	}
	var media []byte
	if clip {
		media, err = h.firstPart(ctx, base+p.URI, p)
	} else {
		media, _, err = h.store.ReadAll(ctx, base+p.URI, frame.MaxMedia)
	}
	if err != nil {
		return nil, err
	}
	return frame.JPEG(ctx, init, media)
}

func (h *Handler) firstPart(ctx context.Context, key string, p part) ([]byte, error) {
	if p.Offset < 0 || p.Length < 0 || p.Length > frame.MaxMedia || p.Offset > math.MaxInt64-p.Length {
		return nil, errors.New("invalid poster range")
	}
	value := "bytes=0-"
	if p.Length > 0 {
		value = fmt.Sprintf("bytes=%d-%d", p.Offset, p.Offset+p.Length-1)
	} else if p.Offset != 0 {
		return nil, errors.New("missing range length")
	}
	resp, err := h.store.Get(ctx, key, http.Header{"Range": {value}})
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusPartialContent {
		return nil, errors.New("missing partial response")
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, frame.MaxMedia+1))
	if len(data) > frame.MaxMedia || (p.Length > 0 && int64(len(data)) != p.Length) {
		return nil, errors.New("invalid poster response length")
	}
	return data, err
}

func (c *posterCache) serve(w http.ResponseWriter, r *http.Request, key string, generate func(context.Context) ([]byte, error)) {
	if c.dir == "" {
		missingPoster(w, r)
		return
	}
	path := filepath.Join(c.dir, key)
	value, err, _ := c.pending.Do(path, func() (any, error) {
		if f, err := os.Open(path); err == nil {
			data, err := io.ReadAll(io.LimitReader(f, frame.MaxJPEG+1))
			f.Close()
			if err == nil && len(data) > 0 && len(data) <= frame.MaxJPEG {
				return data, nil
			}
		}
		ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
		defer cancel()
		select {
		case c.slots <- struct{}{}:
			defer func() { <-c.slots }()
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		data, err := generate(ctx)
		if err != nil {
			return nil, err
		}
		dir := filepath.Dir(path)
		if err = os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		f, err := os.CreateTemp(dir, ".poster-*")
		if err != nil {
			return nil, err
		}
		defer os.Remove(f.Name())
		_, err = f.Write(data)
		if closeErr := f.Close(); err != nil || closeErr != nil {
			return nil, errors.Join(err, closeErr)
		}
		return data, os.Rename(f.Name(), path)
	})
	if err != nil {
		missingPoster(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	cacheFor(w, "public, max-age=3600")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Write(value.([]byte))
}

func (c *posterCache) sweep(now time.Time) {
	filepath.WalkDir(c.dir, func(path string, d fs.DirEntry, err error) error {
		if err == nil && d.Type().IsRegular() && filepath.Ext(path) == ".jpg" {
			if info, err := d.Info(); err == nil && now.Sub(info.ModTime()) > 31*24*time.Hour {
				os.Remove(path)
			}
		}
		return nil
	})
}
