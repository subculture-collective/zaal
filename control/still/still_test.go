package still

import (
	"bytes"
	"context"
	"fmt"
	"github.com/subculture-collective/zaal/control/directory"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"testing"
	"time"
)

func TestGrab(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/live/index.m3u8", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "#EXT-X-STREAM-INF:RESOLUTION=1280x720\nsource/a\n#EXT-X-STREAM-INF:RESOLUTION=426x240\nsmall/a\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\n360p/a\n")
	})
	mux.HandleFunc("/live/360p/a", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:1,\nold.mp4\n#EXTINF:1,\nnew.mp4\n#EXT-X-PART:URI=\"part.mp4\"\n")
	})
	for _, name := range []string{"init.mp4", "new.mp4"} {
		mux.HandleFunc("/live/360p/"+name, func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, name) })
	}
	server := httptest.NewServer(mux)
	defer server.Close()
	var src source
	decode := func(_ context.Context, a, b []byte) ([]byte, error) { return append(a, b...), nil }
	for _, want := range []string{"init.mp4new.mp4", ""} {
		got, err := src.grab(t.Context(), server.URL+"/live/index.m3u8", decode)
		if err != nil || string(got) != want {
			t.Fatal(string(got), err)
		}
	}
	mux.HandleFunc("/redirect", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/live/index.m3u8", 302) })
	if _, err := fetch(t.Context(), server.URL+"/redirect", 1024); err == nil {
		t.Fatal("followed redirect")
	}
	if _, err := src.grab(t.Context(), server.URL+"/absent", decode); err != missing {
		t.Fatal(err)
	}
}

func TestLocalOnly(t *testing.T) {
	for _, ref := range []string{"//remote/x", "http://remote/x", "/x", "../x", "a/../x", "%2e%2e/x", "a?x", "a\\x"} {
		if _, err := resolve("http://127.0.0.1/live/index.m3u8", ref); err == nil {
			t.Error(ref)
		}
	}
	if local("http://example.org/{broadcast}/index.m3u8") {
		t.Fatal("remote origin")
	}
}

func TestLifecycle(t *testing.T) {
	w, err := New("http://127.0.0.1:4707/{broadcast}/index.m3u8")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	const id = "abc.hang"
	s := &stream{started: now}
	w.streams[id] = s
	s.finish(id, now, nil, missing)
	if s.next != now.Add(5*time.Second) {
		t.Fatal(s.next)
	}
	check := func(path string, status int) {
		t.Helper()
		r := httptest.NewRecorder()
		w.ServeHTTP(r, httptest.NewRequest("GET", path, nil))
		h := r.Header()
		if r.Code != status {
			t.Fatal(path, r.Code)
		}
		if status == 404 {
			if h.Get("Cache-Control") != "no-store" {
				t.Fatal(h)
			}
		} else if h.Get("Content-Type") != "image/jpeg" || h.Get("Cache-Control") != "public, max-age=60" || h.Get("Content-Security-Policy") != "default-src 'none'; sandbox" || h.Get("X-Content-Type-Options") != "nosniff" || r.Body.String() != "jpeg" {
			t.Fatal(h)
		}
	}
	var paths []string
	for i := 2; i >= 0; i-- {
		at := now.Add(-time.Duration(i) * time.Second)
		s.finish(id, at, []byte("jpeg"), nil)
		if s.next != at.Add(30*time.Second) {
			t.Fatal(s.next)
		}
		paths = append(paths, w.URL(id, now))
	}
	check(paths[0], 404)
	check(paths[1], 200)
	check(paths[2], 200)
	check(paths[2]+"x", 404)
	s.images[0].at = now.Add(-time.Minute)
	if w.URL(id, now) != "" {
		t.Fatal("expired URL")
	}
	check(paths[2], 404)
	w.syncLive(t.Context(), nil, now)
	check(paths[1], 404)
}

func TestWorkerPublishesAndRemoves(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("no ffmpeg")
	}
	data, err := exec.Command("ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=640x360", "-frames:v", "1", "-c:v", "mpeg4", "-threads", "1", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
	if err != nil {
		t.Fatal(err)
	}
	split := bytes.Index(data, []byte("moof")) - 4
	if split <= 0 {
		t.Fatal("missing fragment")
	}
	files := map[string][]byte{
		"/abc.hang/index.m3u8": []byte("#EXT-X-STREAM-INF:RESOLUTION=640x360\nvideo.m3u8"),
		"/abc.hang/video.m3u8": []byte("#EXT-X-MAP:URI=\"init.mp4\"\n#EXTINF:1,\nseg.mp4"),
		"/abc.hang/init.mp4":   data[:split],
		"/abc.hang/seg.mp4":    data[split:],
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write(files[r.URL.Path]) }))
	defer server.Close()
	w, err := New(server.URL + "/{broadcast}/index.m3u8")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	w.syncLive(t.Context(), []directory.Channel{{Broadcast: "abc.hang", StartedAt: now}}, now)
	for time.Since(now) < 10*time.Second {
		if path := w.URL("abc.hang", now); path != "" {
			if !bytes.HasPrefix(w.lookup(path), []byte{0xff, 0xd8}) {
				t.Fatal("missing JPEG")
			}
			w.syncLive(t.Context(), nil, time.Now())
			if w.lookup(path) != nil {
				t.Fatal("offline preview")
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("no preview")
}
