package hlsedge

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/subculture-collective/zaal/control/session"
)

const broadcast = "alice.hang"

var pub, key, _ = ed25519.GenerateKey(nil)

func token(ttl time.Duration) string {
	return session.SignHLS(key, broadcast, time.Now().Add(ttl))
}

// packager is an origin that counts what it is asked. A playlist asked for by
// number, and the part it hints at, are held until the live edge gets there.
type packager struct {
	*httptest.Server
	mu    sync.Mutex
	moved *sync.Cond
	edge  int // The newest part. Three make a segment.
	seen  map[string]int
}

func newPackager(t testing.TB) *packager {
	p := &packager{seen: map[string]int{}, edge: 9}
	p.moved = sync.NewCond(&p.mu)
	p.Server = httptest.NewServer(p)
	t.Cleanup(p.Close)
	return p
}

func (p *packager) advance() {
	p.mu.Lock()
	p.edge++
	p.mu.Unlock()
	p.moved.Broadcast()
}

// count returns how often each URL was asked for, and the total.
func (p *packager) count() (map[string]int, int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	total, seen := 0, map[string]int{}
	for url, n := range p.seen {
		seen[url] = n
		total += n
	}
	return seen, total
}

func (p *packager) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.seen[r.URL.RequestURI()]++
	file, ok := strings.CutPrefix(r.URL.Path, "/"+broadcast+"/")
	if !ok {
		http.NotFound(w, r)
		return
	}
	wait := func(part int) {
		for p.edge < part {
			p.moved.Wait()
		}
	}
	switch {
	case file == "index.m3u8" || strings.HasSuffix(file, "_init.mp4"):
		fmt.Fprint(w, file)
	case strings.HasSuffix(file, ".m3u8"):
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		if msn, err := strconv.Atoi(r.URL.Query().Get("_HLS_msn")); err == nil {
			part, _ := strconv.Atoi(r.URL.Query().Get("_HLS_part"))
			wait(3*msn + part)
		}
		fmt.Fprint(w, p.edge)
	default:
		n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(file, "source/part"), ".mp4"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		wait(n)
		fmt.Fprintf(w, "part %d", n)
	}
}

func newEdge(t testing.TB, origin string, change func(*Config)) (*Edge, *httptest.Server) {
	t.Helper()
	u, err := url.Parse(origin)
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{Origin: u, Keys: []ed25519.PublicKey{pub}, CacheBytes: 64 << 20}
	if change != nil {
		change(&cfg)
	}
	e, err := New(cfg, prometheus.NewRegistry())
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(e)
	t.Cleanup(server.Close)
	return e, server
}

func get(t testing.TB, url string) (*http.Response, string) {
	t.Helper()
	resp, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp, string(body)
}

func TestRefusesWithoutAGoodToken(t *testing.T) {
	origin := newPackager(t)
	_, edge := newEdge(t, origin.URL, nil)
	good := token(time.Hour)
	expires, signature, _ := strings.Cut(good, ".")
	// The same length, so only the signature check can tell.
	raw, _ := base64.RawURLEncoding.DecodeString(signature)
	raw[10] ^= 1
	tampered := expires + "." + base64.RawURLEncoding.EncodeToString(raw)
	later, _ := strconv.Atoi(expires)
	// A copy in memory must not be a way around the check.
	if resp, body := get(t, edge.URL+"/"+good+"/alice.hang/source/part3.mp4"); resp.StatusCode != 200 || body != "part 3" {
		t.Fatalf("a good token: %d %q", resp.StatusCode, body)
	}
	_, before := origin.count()
	for name, path := range map[string]string{
		"missing":           "/alice.hang/source/part3.mp4",
		"empty":             "//alice.hang/source/part3.mp4",
		"expired":           "/" + token(-time.Second) + "/alice.hang/source/part3.mp4",
		"another broadcast": "/" + good + "/bob.hang/source/part3.mp4",
		"tampered":          "/" + tampered + "/alice.hang/source/part3.mp4",
		"a later expiry":    fmt.Sprintf("/%d.%s/alice.hang/source/part3.mp4", later+3600, signature),
		"in the query":      "/alice.hang/source/part3.mp4?token=" + good,
		"climbing, encoded": "/" + good + "/alice.hang%2F..%2Fbob.hang/index.m3u8",
		"only a token":      "/" + good,
		"the root":          "/",
	} {
		// Not http.Get, which would tidy the path first.
		req, _ := http.NewRequest(http.MethodGet, edge.URL, nil)
		req.URL.Opaque = "//" + req.URL.Host + path
		resp, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != http.StatusForbidden || resp.Header.Get("Cache-Control") != "no-store" ||
			resp.Header.Get("Access-Control-Allow-Origin") != "*" {
			t.Errorf("%s: %d %v", name, resp.StatusCode, resp.Header)
		}
	}
	if _, after := origin.count(); after != before {
		t.Errorf("refused requests reached the origin %d times", after-before)
	}
}

func TestATokenExpiresWhileKnown(t *testing.T) {
	origin := newPackager(t)
	e, _ := newEdge(t, origin.URL, nil)
	now := time.Now()
	e.now = func() time.Time { return now }
	path := "/" + session.SignHLS(key, broadcast, now.Add(10*time.Second)) + "/alice.hang/source/part3.mp4"
	ask := func() *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		return rec
	}
	rec := ask()
	// A cache in front may not keep it past the token.
	if got := rec.Header().Get("Cache-Control"); rec.Code != 200 || got != "public, max-age=9" && got != "public, max-age=10" {
		t.Fatalf("%d, %q", rec.Code, got)
	}
	now = now.Add(11 * time.Second)
	if rec := ask(); rec.Code != http.StatusForbidden {
		t.Fatalf("after expiry: %d", rec.Code)
	}
}

func TestTwoHundredViewersAreOneToTheOrigin(t *testing.T) {
	const viewers, parts = 200, 12
	origin := newPackager(t)
	_, edge := newEdge(t, origin.URL, nil)
	client := &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: 2 * viewers}}
	var failures atomic.Int32
	fetch := func(url string) {
		resp, err := client.Get(url)
		if err != nil {
			failures.Add(1)
			return
		}
		defer resp.Body.Close()
		if _, err := io.Copy(io.Discard, resp.Body); err != nil || resp.StatusCode != 200 {
			failures.Add(1)
		}
	}
	var wg sync.WaitGroup
	for v := range viewers {
		// Every viewer has a token of their own.
		base := edge.URL + "/" + token(time.Hour+time.Duration(v)*time.Second) + "/alice.hang/"
		wg.Go(func() {
			fetch(base + "index.m3u8")
			fetch(base + "source/video1_init.mp4")
			for n := 10; n < 10+parts; n++ {
				// A low-latency player waits for the next playlist and for the
				// part the last one hinted at, together.
				var both sync.WaitGroup
				both.Go(func() { fetch(fmt.Sprintf("%ssource/video1_stream.m3u8?_HLS_msn=%d&_HLS_part=%d", base, n/3, n%3)) })
				both.Go(func() { fetch(fmt.Sprintf("%ssource/part%d.mp4", base, n)) })
				both.Wait()
			}
		})
	}
	done := make(chan struct{})
	go func() {
		for {
			select {
			case <-done:
				return
			case <-time.After(60 * time.Millisecond):
				origin.advance()
			}
		}
	}()
	wg.Wait()
	close(done)
	if failures.Load() > 0 {
		t.Fatalf("%d requests failed", failures.Load())
	}
	seen, total := origin.count()
	for url, n := range seen {
		if n != 1 {
			t.Errorf("%s: asked for %d times", url, n)
		}
	}
	if want := 2 + 2*parts; total != want {
		t.Errorf("%d requests to the origin, want %d", total, want)
	}
	t.Logf("%d viewers made %d requests; the origin saw %d", viewers, viewers*(2+2*parts), total)
}

func TestOneCopyWhateverTheQuery(t *testing.T) {
	origin := newPackager(t)
	_, edge := newEdge(t, origin.URL, nil)
	base := edge.URL + "/" + token(time.Hour) + "/alice.hang/source/"
	for _, path := range []string{
		"part3.mp4", "part3.mp4?x=1", "part3.mp4?_HLS_msn=2",
		"v_stream.m3u8?_HLS_msn=2&_HLS_part=1", "v_stream.m3u8?_HLS_part=1&_HLS_msn=2", "v_stream.m3u8?_HLS_msn=02&_HLS_part=1&bust=9",
	} {
		if resp, _ := get(t, base+path); resp.StatusCode != 200 {
			t.Errorf("%s: %d", path, resp.StatusCode)
		}
	}
	seen, total := origin.count()
	if total != 2 || seen["/alice.hang/source/v_stream.m3u8?_HLS_msn=2&_HLS_part=1"] != 1 {
		t.Errorf("the origin saw %v", seen)
	}
	for _, path := range []string{"v_stream.m3u8?_HLS_msn=x", "part3.ts", "a/part3.mp4", "%2e%2e/part3.mp4", "../../bob.hang/index.m3u8", ".part3.mp4", ""} {
		if resp, _ := get(t, base+path); resp.StatusCode != http.StatusNotFound {
			t.Errorf("%q: %d", path, resp.StatusCode)
		}
	}
	if _, after := origin.count(); after != total {
		t.Error("a name the packager never uses reached the origin")
	}
}

func TestCopiesGoOutOfDate(t *testing.T) {
	origin := newPackager(t)
	e, _ := newEdge(t, origin.URL, nil)
	now := time.Now()
	e.now = func() time.Time { return now }
	base := "/" + session.SignHLS(key, broadcast, now.Add(time.Hour)) + "/alice.hang/source/"
	ask := func(path string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, base+path, nil))
		return rec
	}
	ask("v_stream.m3u8")
	origin.advance()
	now = now.Add(200 * time.Millisecond)
	if body := ask("v_stream.m3u8").Body.String(); body != "10" {
		t.Errorf("a plain playlist 200 ms later: part %s", body)
	}
	ask("v_stream.m3u8?_HLS_msn=3&_HLS_part=0")
	now = now.Add(5 * time.Second)
	rec := ask("v_stream.m3u8?_HLS_msn=3&_HLS_part=0")
	if rec.Header().Get("Age") != "5" || rec.Header().Get("Cache-Control") != "public, max-age=6" {
		t.Errorf("a reload 5 s later: %v", rec.Header())
	}
	// A file that is missing is asked for again a second later.
	for range 3 {
		if rec := ask("nothing.mp4"); rec.Code != http.StatusNotFound {
			t.Errorf("a missing file: %d", rec.Code)
		}
	}
	now = now.Add(time.Second)
	ask("nothing.mp4")
	if seen, _ := origin.count(); seen["/alice.hang/source/nothing.mp4"] != 2 {
		t.Errorf("a missing file: asked for %d times", seen["/alice.hang/source/nothing.mp4"])
	}
}

func TestMemoryIsBounded(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write(make([]byte, 4<<20))
	}))
	defer origin.Close()
	e, edge := newEdge(t, origin.URL, func(c *Config) { c.CacheBytes = 16 << 20 })
	base := edge.URL + "/" + token(time.Hour) + "/alice.hang/source/"
	for n := range 10 {
		get(t, fmt.Sprintf("%spart%d.mp4", base, n))
		if size := e.files.size(); size > 16<<20 {
			t.Fatalf("%d bytes held after %d files", size, n+1)
		}
	}
	if n := len(e.files.entries); n != 3 {
		t.Errorf("%d files held, want the last 3", n)
	}
}

func TestALeavingViewerDoesNotStopTheOthers(t *testing.T) {
	origin := newPackager(t)
	e, _ := newEdge(t, origin.URL, nil)
	path := "/" + token(time.Hour) + "/alice.hang/source/part10.mp4"
	ctx, leave := context.WithCancel(t.Context())
	left := make(chan struct{})
	go func() {
		e.ServeHTTP(httptest.NewRecorder(), httptest.NewRequestWithContext(ctx, http.MethodGet, path, nil))
		close(left)
	}()
	for _, total := origin.count(); total == 0; _, total = origin.count() {
		time.Sleep(time.Millisecond)
	}
	stayed := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		e.ServeHTTP(stayed, httptest.NewRequest(http.MethodGet, path, nil))
		close(done)
	}()
	leave()
	<-left
	origin.advance()
	<-done
	if _, total := origin.count(); stayed.Body.String() != "part 10" || total != 1 {
		t.Errorf("%q after %d requests", stayed.Body, total)
	}
}

func TestHealthFollowsTheOrigin(t *testing.T) {
	origin := newPackager(t)
	_, near := newEdge(t, origin.URL, nil)
	_, far := newEdge(t, near.URL, func(c *Config) { c.ForwardTokens = true })
	_, stream := newEdge(t, origin.URL, func(c *Config) { c.HealthPath = "/bob.hang/index.m3u8" })
	for name, server := range map[string]*httptest.Server{"near": near, "far": far} {
		if resp, _ := get(t, server.URL+"/healthz"); resp.StatusCode != 200 {
			t.Errorf("%s: %d", name, resp.StatusCode)
		}
	}
	if resp, _ := get(t, stream.URL+"/healthz"); resp.StatusCode != 503 {
		t.Errorf("a stream that is not there: %d", resp.StatusCode)
	}
	origin.Close()
	time.Sleep(1100 * time.Millisecond)
	// The far one asks the near one, which must not answer from memory either.
	for name, server := range map[string]*httptest.Server{"near": near, "far": far} {
		if resp, _ := get(t, server.URL+"/healthz"); resp.StatusCode != 503 {
			t.Errorf("%s with the origin gone: %d", name, resp.StatusCode)
		}
	}
	if resp, _ := get(t, near.URL+"/"+token(time.Hour)+"/alice.hang/index.m3u8"); resp.StatusCode != 502 {
		t.Errorf("a file with the origin gone: %d", resp.StatusCode)
	}
}

func TestAnEdgeBehindAnEdge(t *testing.T) {
	origin := newPackager(t)
	_, near := newEdge(t, origin.URL, nil)
	_, far := newEdge(t, near.URL, func(c *Config) { c.ForwardTokens = true })
	if resp, body := get(t, far.URL+"/"+token(time.Hour)+"/alice.hang/source/part3.mp4"); resp.StatusCode != 200 || body != "part 3" {
		t.Fatalf("%d %q", resp.StatusCode, body)
	}
	// The near one could refuse it while others wait for the same file.
	soon := token(20 * time.Second)
	if resp, _ := get(t, far.URL+"/"+soon+"/alice.hang/source/part4.mp4"); resp.StatusCode != http.StatusForbidden {
		t.Errorf("a token about to expire: %d", resp.StatusCode)
	}
	if resp, _ := get(t, near.URL+"/"+soon+"/alice.hang/source/part4.mp4"); resp.StatusCode != 200 {
		t.Errorf("the same, near the packager: %d", resp.StatusCode)
	}
}

func TestMethodsAndRanges(t *testing.T) {
	origin := newPackager(t)
	e, _ := newEdge(t, origin.URL, nil)
	path := "/" + token(time.Hour) + "/alice.hang/source/part3.mp4"
	ask := func(method string, header http.Header) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, nil)
		req.Header = header
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec
	}
	if rec := ask(http.MethodGet, http.Header{"Range": {"bytes=0-3"}}); rec.Code != 206 || rec.Body.String() != "part" {
		t.Errorf("a range: %d %q", rec.Code, rec.Body)
	}
	if rec := ask(http.MethodHead, nil); rec.Code != 200 || rec.Body.Len() != 0 || rec.Header().Get("Content-Length") != "6" {
		t.Errorf("HEAD: %d %v", rec.Code, rec.Header())
	}
	if rec := ask(http.MethodOptions, nil); rec.Code != 204 || rec.Header().Get("Access-Control-Allow-Origin") != "*" {
		t.Errorf("OPTIONS: %d", rec.Code)
	}
	if rec := ask(http.MethodPost, nil); rec.Code != 405 {
		t.Errorf("POST: %d", rec.Code)
	}
}
