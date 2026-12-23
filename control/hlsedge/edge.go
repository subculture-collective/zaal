// Package hlsedge serves a packager's LL-HLS to viewers who hold a token for the
// broadcast, and asks the origin for each file once however many viewers wait
// for it. It runs beside the packager, or beside a relay on another server.
//
// A URL is /<token>/<broadcast>/<file>; control/session makes and checks the
// tokens. The token is not part of a file's cache key, so viewers with different
// tokens share one copy.
package hlsedge

import (
	"bytes"
	"cmp"
	"context"
	"crypto/ed25519"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/subculture-collective/zaal/control/session"
)

const (
	// The origin holds a blocking playlist reload, or the request for a hinted
	// part, until there is something to send: a few segments at most.
	originTimeout = 20 * time.Second
	healthTimeout = 3 * time.Second
	// A viewer who takes longer than this to receive a file is cut off. It
	// covers the wait for the origin too.
	writeTimeout = 60 * time.Second
	// The largest file kept: a 1 s segment at 100 Mbps is 12.5 MB.
	maxFile = 16 << 20
	// Requests to the origin at once. Viewers do not add to them, files do.
	maxOrigin = 512
	// Tokens known to be good, so that not every request costs a signature check.
	maxVerified = 10_000
)

// Config says what an Edge serves and to whom.
type Config struct {
	// Origin is the packager, or with ForwardTokens another edge. A file is
	// asked for at <Origin>/<broadcast>/<file>.
	Origin *url.URL
	// ForwardTokens keeps the viewer's token in the origin's URL, for an origin
	// that checks tokens itself. The origin then need not be private.
	ForwardTokens bool
	// Keys are the public halves of the keys tokens may be signed with.
	Keys []ed25519.PublicKey
	// CacheBytes bounds the files kept in memory.
	CacheBytes int64
	// HealthPath is asked of the origin for /healthz, and must answer 200. Empty:
	// the /healthz of an origin that is an edge; otherwise any answer from the
	// packager will do, as it has no page of its own for this.
	HealthPath string
}

// Edge is the HTTP handler.
type Edge struct {
	cfg    Config
	files  *cache
	client *http.Client
	slots  chan struct{}
	now    func() time.Time

	mu       sync.RWMutex
	verified map[string]time.Time

	logMu  sync.Mutex
	logged time.Time

	requests *prometheus.CounterVec
	refused  *prometheus.CounterVec
	origin   *prometheus.CounterVec
	sent     prometheus.Counter
	waiting  prometheus.Gauge
}

// New returns an Edge whose metrics are registered with reg.
func New(cfg Config, reg prometheus.Registerer) (*Edge, error) {
	if cfg.Origin == nil || (cfg.Origin.Scheme != "http" && cfg.Origin.Scheme != "https") || cfg.Origin.Host == "" {
		return nil, errors.New("the origin must be an http or https URL")
	}
	if len(cfg.Keys) == 0 {
		return nil, errors.New("an edge needs at least one public key; it would serve nobody")
	}
	if cfg.CacheBytes < maxFile {
		return nil, fmt.Errorf("the cache must hold at least one file of %d MiB", maxFile>>20)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	transport.MaxIdleConnsPerHost = maxOrigin
	transport.MaxIdleConns = maxOrigin
	transport.DisableCompression = true
	counter := func(name, help string, labels ...string) *prometheus.CounterVec {
		return prometheus.NewCounterVec(prometheus.CounterOpts{Name: "switchtv_hlsedge_" + name, Help: help}, labels)
	}
	e := &Edge{
		cfg: cfg,
		client: &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
		slots:    make(chan struct{}, maxOrigin),
		now:      time.Now,
		verified: map[string]time.Time{},
		requests: counter("requests_total", "Viewers' requests with a good token: hit (from memory), coalesced (waited for another's), miss (asked the origin).", "kind", "result"),
		refused:  counter("refused_total", "Requests refused for their token.", "reason"),
		origin:   counter("origin_requests_total", "Requests to the origin, by its answer; error is no answer.", "kind", "status"),
		sent:     prometheus.NewCounter(prometheus.CounterOpts{Name: "switchtv_hlsedge_sent_bytes_total", Help: "Bytes of files sent to viewers."}),
		waiting:  prometheus.NewGauge(prometheus.GaugeOpts{Name: "switchtv_hlsedge_waiting", Help: "Viewers' requests waiting for the origin."}),
	}
	e.files = newCache(cfg.CacheBytes, func() time.Time { return e.now() })
	size := prometheus.NewGaugeFunc(prometheus.GaugeOpts{Name: "switchtv_hlsedge_cache_bytes", Help: "Files held in memory."},
		func() float64 { return float64(e.files.size()) })
	for _, c := range []prometheus.Collector{e.requests, e.refused, e.origin, e.sent, e.waiting, size} {
		if err := reg.Register(c); err != nil {
			return nil, err
		}
	}
	return e, nil
}

// kind is a sort of file, and how long it is good for.
type kind struct {
	name string
	// How long the edge answers with its copy.
	keep time.Duration
	// What caches after it are told, in seconds: max-age counts nothing shorter.
	maxAge int
}

var (
	index = kind{"index", time.Second, 1}
	// A plain playlist is out of date with the next part. This only stops a
	// crowd that joins together from asking for it one after another.
	playlist = kind{"playlist", 100 * time.Millisecond, 1}
	// A playlist asked for by its number is the answer to that question for good;
	// the HLS specification suggests six target durations.
	reload = kind{"reload", 6 * time.Second, 6}
	// No two files share a name, so a copy cannot go out of date.
	media = kind{"media", 30 * time.Second, 30}
	// A missing file or a failed origin: asked for again once a second.
	failed = kind{"failed", time.Second, 1}
)

// The names the packager gives files: index.m3u8, then <rendition>/<file>.
var fileName = regexp.MustCompile(`^(?:index\.m3u8|[a-zA-Z0-9_-][a-zA-Z0-9_.-]*/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(?:m3u8|mp4))$`)

// classify returns the sort of file asked for and the query to send on: the
// playlist's delivery directives in one order, and nothing else, so that no
// parameter a viewer adds makes a second copy.
func classify(file string, query url.Values) (kind, string, bool) {
	switch {
	case !fileName.MatchString(file):
		return kind{}, "", false
	case file == "index.m3u8":
		return index, "", true
	case strings.HasSuffix(file, ".mp4"):
		return media, "", true
	}
	k := playlist
	var directives []string
	for _, name := range []string{"_HLS_msn", "_HLS_part"} {
		value := query.Get(name)
		if value == "" {
			continue
		}
		n, err := strconv.ParseUint(value, 10, 63)
		if err != nil {
			return kind{}, "", false
		}
		directives = append(directives, name+"="+strconv.FormatUint(n, 10))
		k = reload
	}
	if skip := query.Get("_HLS_skip"); skip == "YES" || skip == "v2" {
		directives = append(directives, "_HLS_skip="+skip)
	}
	return k, strings.Join(directives, "&"), true
}

func (e *Edge) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(writeTimeout))
	h := w.Header()
	// Players load the stream from pages on other origins, some of them
	// cross-origin isolated. They read Age to find the live edge.
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Expose-Headers", "Age, Date")
	h.Set("Cross-Origin-Resource-Policy", "cross-origin")
	switch r.Method {
	case http.MethodGet, http.MethodHead:
	case http.MethodOptions:
		h.Set("Access-Control-Allow-Methods", "GET, HEAD")
		h.Set("Access-Control-Allow-Headers", "Range")
		h.Set("Access-Control-Max-Age", "86400")
		w.WriteHeader(http.StatusNoContent)
		return
	default:
		h.Set("Allow", "GET, HEAD, OPTIONS")
		http.Error(w, "GET only", http.StatusMethodNotAllowed)
		return
	}
	if r.URL.Path == "/healthz" {
		e.health(w, r)
		return
	}

	token, rest, _ := strings.Cut(strings.TrimPrefix(r.URL.EscapedPath(), "/"), "/")
	broadcast, file, _ := strings.Cut(rest, "/")
	expires, err := e.verify(token, broadcast)
	if err != nil {
		reason := "invalid"
		if errors.Is(err, session.ErrHLSExpired) {
			reason = "expired"
		}
		e.refused.WithLabelValues(reason).Inc()
		h.Set("Cache-Control", "no-store")
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	k, query, ok := classify(file, r.URL.Query())
	if !ok {
		h.Set("Cache-Control", "no-store")
		http.NotFound(w, r)
		return
	}

	name := broadcast + "/" + file
	if query != "" {
		name += "?" + query
	}
	f, result := e.files.get(r.Context(), name, e.waiting, func() *answer {
		address := name
		if e.cfg.ForwardTokens {
			address = token + "/" + name
		}
		return e.fetch(k, address, originTimeout)
	})
	if f == nil {
		return // The viewer left.
	}
	e.requests.WithLabelValues(k.name, result).Inc()

	age := f.age + e.now().Sub(f.fetched)
	if age >= time.Second {
		h.Set("Age", strconv.Itoa(int(age/time.Second)))
	}
	// A cache in front may not keep the file past the token in its URL.
	left := int(max(0, expires.Sub(e.now())) / time.Second)
	h.Set("Cache-Control", fmt.Sprintf("public, max-age=%d", min(f.kind.maxAge+int(f.age/time.Second), left)))
	h.Set("Content-Type", f.contentType)
	h.Set("X-Content-Type-Options", "nosniff")
	if r.Method == http.MethodGet {
		e.sent.Add(float64(len(f.body)))
	}
	if f.status == http.StatusOK {
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(f.body))
		return
	}
	w.WriteHeader(f.status)
	if r.Method == http.MethodGet {
		_, _ = w.Write(f.body)
	}
}

// verify checks a token, from memory when it was good before.
func (e *Edge) verify(token, broadcast string) (time.Time, error) {
	now := e.now()
	if e.cfg.ForwardTokens {
		// The origin checks the token again, up to originTimeout later and by a
		// clock of its own, and its refusal would be the answer to every viewer
		// waiting. Players renew long before this.
		now = now.Add(originTimeout + 10*time.Second)
	}
	if !session.ValidBroadcast(broadcast) {
		return time.Time{}, session.ErrHLSToken
	}
	key := token + "/" + broadcast
	e.mu.RLock()
	expires, known := e.verified[key]
	e.mu.RUnlock()
	if known {
		if !now.Before(expires) {
			return expires, session.ErrHLSExpired
		}
		return expires, nil
	}
	expires, err := session.VerifyHLS(e.cfg.Keys, token, broadcast, now)
	if err != nil {
		return expires, err
	}
	e.mu.Lock()
	if len(e.verified) >= maxVerified {
		clear(e.verified)
	}
	e.verified[key] = expires
	e.mu.Unlock()
	return expires, nil
}

// fetch asks the origin for a file. It outlives the viewer who asked first,
// because others may be waiting for the same one.
func (e *Edge) fetch(k kind, name string, timeout time.Duration) *answer {
	fail := func(status int, format string, args ...any) *answer {
		e.log(format, args...)
		return &answer{kind: failed, status: status, contentType: "text/plain; charset=utf-8",
			body: []byte("the origin did not answer\n"), fetched: e.now()}
	}
	select {
	case e.slots <- struct{}{}:
		defer func() { <-e.slots }()
	default:
		return fail(http.StatusServiceUnavailable, "hlsedge: %d requests to the origin already wait", maxOrigin)
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	path, query, _ := strings.Cut(name, "?")
	target := e.cfg.Origin.JoinPath(path)
	target.RawQuery = query
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		return fail(http.StatusBadGateway, "hlsedge: %v", err)
	}
	resp, err := e.client.Do(req)
	if err != nil {
		e.origin.WithLabelValues(k.name, "error").Inc()
		// The error names the URL, which may hold a token.
		return fail(http.StatusBadGateway, "hlsedge: origin: %v", errors.Unwrap(err))
	}
	defer resp.Body.Close()
	e.origin.WithLabelValues(k.name, strconv.Itoa(resp.StatusCode)).Inc()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxFile+1))
	if err != nil {
		return fail(http.StatusBadGateway, "hlsedge: origin: %v", err)
	}
	if len(body) > maxFile {
		return fail(http.StatusBadGateway, "hlsedge: a file of more than %d MiB", maxFile>>20)
	}
	f := &answer{kind: k, status: resp.StatusCode, body: body, fetched: e.now(),
		contentType: cmp.Or(resp.Header.Get("Content-Type"), "application/octet-stream")}
	if seconds, err := strconv.Atoi(resp.Header.Get("Age")); err == nil && seconds > 0 {
		f.age = time.Duration(seconds) * time.Second
	}
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusBadRequest, http.StatusNotFound:
		f.kind, f.contentType = failed, cmp.Or(resp.Header.Get("Content-Type"), "text/plain; charset=utf-8")
	default:
		return fail(http.StatusBadGateway, "hlsedge: the origin answered %d", resp.StatusCode)
	}
	return f
}

// log reports an origin's failure, at most one every ten seconds.
func (e *Edge) log(format string, args ...any) {
	e.logMu.Lock()
	defer e.logMu.Unlock()
	if now := time.Now(); now.Sub(e.logged) >= 10*time.Second {
		e.logged = now
		log.Printf(format, args...)
	}
}

// health answers 200 while the origin does, and 503 otherwise. The origin is
// asked at most once a second.
func (e *Edge) health(w http.ResponseWriter, r *http.Request) {
	path, anyAnswer := e.cfg.HealthPath, false
	if path == "" {
		path, anyAnswer = "/", true
		if e.cfg.ForwardTokens {
			path, anyAnswer = "/healthz", false
		}
	}
	f, _ := e.files.get(r.Context(), "healthz", e.waiting, func() *answer {
		f := e.fetch(kind{"health", time.Second, 0}, path, healthTimeout)
		f.body = nil
		return f
	})
	if f == nil {
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if f.status == http.StatusOK || (anyAnswer && f.status < 500) {
		fmt.Fprintln(w, "ok")
		return
	}
	http.Error(w, "the origin does not answer", http.StatusServiceUnavailable)
}
