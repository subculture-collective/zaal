package vod

import (
	"context"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestRecordingPoster(t *testing.T) {
	m, h := newTest(t)
	recorded(m, "rec/", "alice.hang", true)
	bin := t.TempDir()
	t.Setenv("PATH", bin)
	if err := os.WriteFile(filepath.Join(bin, "ffmpeg"), []byte(`#!/bin/sh
/usr/bin/grep -aq 'media 360p 000003.m4s' || exit 1
printf '\377\330ok\377\331'
`), 0700); err != nil {
		t.Fatal(err)
	}
	url := recordingPosterURL("alice.hang", rec)
	for range 2 {
		w := serve(h, url, nil)
		if w.Code != 200 || w.Header().Get("Content-Type") != "image/jpeg" || w.Header().Get("Cache-Control") != "public, max-age=3600" || w.Header().Get("Content-Security-Policy") != "default-src 'none'; sandbox" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("%d %v", w.Code, w.Header())
		}
		delete(m.objects, "rec/alice.hang/"+rec+"/360p/000003.m4s")
	}
	path := filepath.Join(h.posters.dir, "recordings", "alice.hang", rec+".jpg")
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
	// An unfinished recording must not use even a pre-existing poster.
	liveStore, live := newTest(t)
	live.posters.dir = h.posters.dir
	recorded(liveStore, "rec/", "alice.hang", false)
	liveStore.modified["rec/alice.hang/"+rec+"/source/index.json"] = time.Now()
	if w := serve(live, url, nil); w.Code != 404 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(w.Code)
	}
	h.posters.sweep(time.Now().Add(32 * 24 * time.Hour))
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("expired poster remains")
	}
	if w := serve(h, url, nil); w.Code != 404 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal(w.Code)
	}
}

func TestPosterConcurrentRequests(t *testing.T) {
	c := newPosterCache()
	c.dir = t.TempDir()
	var calls atomic.Int32
	var wg sync.WaitGroup
	for range 10 {
		wg.Go(func() {
			w := httptest.NewRecorder()
			c.serve(w, httptest.NewRequest("GET", "/", nil), "one.jpg", func(context.Context) ([]byte, error) { calls.Add(1); return []byte("image"), nil })
			if w.Body.String() != "image" {
				t.Error(w.Code)
			}
		})
	}
	wg.Wait()
	if calls.Load() != 1 {
		t.Fatal(calls.Load())
	}
}

func TestPosterRange(t *testing.T) {
	m, h := newTest(t)
	m.objects["part"] = []byte("abcd")
	b, err := h.firstPart(t.Context(), "part", part{Length: 2})
	if err != nil || string(b) != "ab" {
		t.Fatalf("%q %v", b, err)
	}
	if _, err := h.firstPart(t.Context(), "part", part{Length: 16<<20 + 1}); err == nil || m.gets != 1 {
		t.Fatal("unbounded range")
	}
}

func TestShortRecordingPoster(t *testing.T) {
	segments := []Segment{{URI: "first", Timescale: 1, Duration: 4}, {URI: "last", Timescale: 1, Duration: 4, Start: 4}}
	if got := posterSegment(segments); got.URI != "first" {
		t.Errorf("short recording chose %s", got.URI)
	}
}

func TestCachedPosterOfRemovedClip(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	ct.cachePoster(t, clip)
	for _, query := range []string{"UPDATE clips SET gone_at=now() WHERE id=$1", "UPDATE clips SET gone_at=NULL, deleted_at=now() WHERE id=$1"} {
		if _, err := ct.pool.Exec(t.Context(), query, clip.ID); err != nil {
			t.Fatal(err)
		}
		if w := ct.get(clip.Poster, "creator"); w.Code != 404 || w.Header().Get("Cache-Control") != "no-store" {
			t.Errorf("removed clip poster: %d", w.Code)
		}
	}
}

func (ct *clipTest) cachePoster(t *testing.T, clip Clip) {
	t.Helper()
	path := filepath.Join(ct.h.posters.dir, "clips", clip.ID+".jpg")
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("poster"), 0600); err != nil {
		t.Fatal(err)
	}
}
