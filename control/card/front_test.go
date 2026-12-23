package card

import (
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// TestFront runs deploy/tv/front.Caddyfile in front of the handler, with its addresses and
// folders moved. It needs the Caddy that deploy/tv/install.sh pins, named by CADDY_BIN.
func TestFront(t *testing.T) {
	caddy := os.Getenv("CADDY_BIN")
	if caddy == "" {
		t.Skip("set CADDY_BIN to check the web front")
	}
	e := newEnv(t)
	dir := t.TempDir()
	for name, text := range map[string]string{
		"dist/index.html": string(e.entry), "site/index.html": "about", "site/404.html": "nothing here",
	} {
		file := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(file), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	// controld, which also answers /api.
	var mode, cookie atomic.Value
	mode.Store("")
	controld := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookie.Store(r.Header.Get("Cookie"))
		switch {
		case strings.HasPrefix(r.URL.Path, "/api/") || mode.Load() == "error":
			http.Error(w, "from controld", http.StatusBadGateway)
		case mode.Load() == "slow":
			time.Sleep(2 * time.Second)
		default:
			e.mux.ServeHTTP(w, r)
		}
	}))
	defer controld.Close()
	// LL-HLS, from the edge that deploy/hlsedge puts in the packager's place.
	hls := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, r.URL.RequestURI())
	}))
	defer hls.Close()

	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(l.Addr().String())
	l.Close()
	config, err := os.ReadFile("../../deploy/tv/front.Caddyfile")
	if err != nil {
		t.Fatal(err)
	}
	text := strings.NewReplacer(
		"http://:4700", "http://:"+port, "bind @LAN_ADDRESS@", "bind 127.0.0.1",
		"127.0.0.1:4701", strings.TrimPrefix(controld.URL, "http://"),
		"/usr/local/lib/switch-tv/web", dir,
	).Replace(string(config))
	file := filepath.Join(dir, "Caddyfile")
	if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(caddy, "run", "--config", file, "--adapter", "caddyfile")
	cmd.Env = []string{"HOME=" + dir, "HLS_UPSTREAM=" + strings.TrimPrefix(hls.URL, "http://")}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	front := "http://127.0.0.1:" + port
	for range 100 {
		if conn, err := net.Dial("tcp", "127.0.0.1:"+port); err == nil {
			conn.Close()
			break
		}
		time.Sleep(50 * time.Millisecond)
	}

	entry, plain := getURL(t, http.MethodGet, front+"/browse", nil)
	if plain != string(e.entry) {
		t.Fatalf("/browse: %d %s", entry.StatusCode, plain)
	}
	same := func(path string, resp *http.Response) {
		t.Helper()
		if resp.StatusCode != http.StatusOK {
			t.Errorf("%s: %d", path, resp.StatusCode)
		}
		for _, name := range []string{"Content-Type", "Cache-Control", "Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy", "Server"} {
			got, want := resp.Header.Values(name), entry.Header.Values(name)
			if strings.Join(got, "|") != strings.Join(want, "|") {
				t.Errorf("%s: %s = %q, the static entry has %q", path, name, got, want)
			}
		}
	}
	pages := map[string]string{
		"/@alice": "Alice on Zaal", "/watch/alice?t=1": "Alice on Zaal",
		"/watch/alice/recordings/" + rec + "?t=45": "Old run · Alice on Zaal", "/clips/" + clipID + "/": "The save · Alice on Zaal",
	}
	for path, title := range pages {
		resp, body := getURL(t, http.MethodGet, front+path, http.Header{"Cookie": {"__Host-session=x"}})
		same(path, resp)
		if got := parseHead(t, []byte(body))["title"]; got != title {
			t.Errorf("%s: title %q", path, got)
		}
		if cookie.Load() != "" {
			t.Errorf("%s: controld got the visitor's cookie", path)
		}
		if resp, _ := getURL(t, http.MethodGet, front+path, http.Header{"If-None-Match": {resp.Header.Get("ETag")}}); resp.StatusCode != http.StatusNotModified {
			t.Errorf("%s again: %d", path, resp.StatusCode)
		}
	}
	for _, path := range []string{"/@nobody", "/clips/nope"} {
		resp, body := getURL(t, http.MethodGet, front+path, nil)
		same(path, resp)
		if body != plain {
			t.Errorf("%s: not the plain entry", path)
		}
	}
	// Addresses that were missing still are, the route's own prefix among them.
	for _, path := range []string{"/nothing", "/watch", "/watch/Alice", "/watch/alice/x", "/@a%2Fb", "/card/@alice"} {
		if resp, body := getURL(t, http.MethodGet, front+path, nil); resp.StatusCode != http.StatusNotFound || body != "nothing here" {
			t.Errorf("%s: %d %s", path, resp.StatusCode, body)
		}
	}
	if resp, _ := getURL(t, http.MethodPost, front+"/watch/alice", nil); resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("POST: %d", resp.StatusCode)
	}

	if resp, body := getURL(t, http.MethodGet, front+"/hls/1.x/alice.hang/source/v.m3u8?_HLS_msn=4", nil); resp.StatusCode != http.StatusOK || body != "/1.x/alice.hang/source/v.m3u8?_HLS_msn=4" {
		t.Errorf("/hls: %d %q", resp.StatusCode, body)
	}

	// Without controld the plain entry opens, whatever the browser kept from before.
	fallback := func(why string) {
		t.Helper()
		for path := range pages {
			for _, header := range []http.Header{nil, {"If-None-Match": {entry.Header.Get("ETag")}, "Range": {"bytes=0-9"}}} {
				start := time.Now()
				resp, body := getURL(t, http.MethodGet, front+path, header)
				same(why+" "+path, resp)
				if body != plain {
					t.Errorf("%s: %s: not the plain entry: %q", why, path, body)
				}
				if took := time.Since(start); took > 1800*time.Millisecond {
					t.Errorf("%s: %s took %v", why, path, took)
				}
			}
		}
	}
	mode.Store("error")
	fallback("error")
	if resp, body := getURL(t, http.MethodGet, front+"/api/x", nil); resp.StatusCode != http.StatusBadGateway || body != "from controld\n" {
		t.Errorf("/api: %d %q", resp.StatusCode, body)
	}
	mode.Store("slow")
	fallback("slow")
	controld.CloseClientConnections()
	controld.Close()
	fallback("down")
	if resp, body := getURL(t, http.MethodGet, front+"/api/x", nil); resp.StatusCode != http.StatusBadGateway || body != "" {
		t.Errorf("/api without controld: %d %q", resp.StatusCode, body)
	}
}
