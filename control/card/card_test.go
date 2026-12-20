package card

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/net/html"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/channel"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/vod"
)

const (
	origin = "https://zaal.example"
	rec    = "20261205T211135.123456Z"
	clipID = "AbCdEf_-1234"
	// What a streamer might type to break out of a tag.
	nasty = `</title><script>alert("1")</script> & 'x'`
)

var cardDB = pgtest.NewTemplate(auth.Migrate, vod.Migrate, channel.Migrate)

func TestMain(m *testing.M) { cardDB.Run(m) }

type env struct {
	*testing.T
	pool       *pgxpool.Pool
	h          *Handler
	mux        *http.ServeMux
	entry      []byte
	live       []directory.Channel
	liveErr    error
	recordings map[string]*vod.Recording
	clips      map[string]*vod.Clip
}

// newEnv serves cards in the repository's own entry page. Alice and mature are streamers with
// info, plain is one without, and dave is a viewer, so he has no channel.
func newEnv(t *testing.T) *env {
	t.Helper()
	entry, err := os.ReadFile("../../web/index.html")
	if err != nil {
		t.Fatal(err)
	}
	e := &env{T: t, pool: cardDB.Pool(t), entry: entry, recordings: map[string]*vod.Recording{}, clips: map[string]*vod.Clip{}}
	for _, u := range [][2]string{{"Alice", "streamer"}, {"mature", "streamer"}, {"plain", "admin"}, {"dave", "viewer"}} {
		e.exec("INSERT INTO users (email, name, password_hash, role) VALUES (lower($1) || '@example.com', $1, 'x', $2)", u[0], u[1])
	}
	for _, name := range []string{"Alice", "mature"} {
		e.exec(`INSERT INTO channel_info (user_id, title, category, about, avatar_file, mature)
			SELECT id, 'Speedrun night', 'Chess', E'Runs  and\nchat.', '0123456789abcdef.png', name = 'mature' FROM users WHERE name = $1`, name)
	}
	started := time.Date(2026, 12, 5, 21, 11, 35, 0, time.UTC)
	for _, name := range []string{"alice", "mature"} {
		e.recordings[name+".hang"] = &vod.Recording{ID: rec, Title: "Old run", Category: "Go", StartedAt: &started, Poster: "/api/vods/" + name + ".hang/" + rec + "/poster.jpg"}
	}
	e.clips[clipID] = &vod.Clip{ID: clipID, Broadcast: "alice.hang", Title: "The save", By: "dave", DurationMS: 29600, Poster: "/api/clips/" + clipID + "/poster.jpg"}
	e.clips["mature-clip-"] = &vod.Clip{ID: "mature-clip-", Broadcast: "mature.hang/transcode.hang", By: "dave", DurationMS: 5000, Poster: "/api/clips/mature-clip-/poster.jpg"}
	file := filepath.Join(t.TempDir(), "index.html")
	if err := os.WriteFile(file, entry, 0o600); err != nil {
		t.Fatal(err)
	}
	e.h = New(Config{
		DB: e.pool, Entry: file, PublicURL: origin + "/",
		Live: func(context.Context) ([]directory.Channel, error) { return e.live, e.liveErr },
		Recording: func(_ context.Context, broadcast, id string) (*vod.Recording, error) {
			if id != rec {
				return nil, nil
			}
			return e.recordings[broadcast], nil
		},
		Clip: func(_ context.Context, id string) (*vod.Clip, error) { return e.clips[id], nil },
	})
	e.mux = http.NewServeMux()
	e.h.Routes(e.mux)
	return e
}

func (e *env) exec(query string, args ...any) {
	e.Helper()
	if _, err := e.pool.Exec(e.Context(), query, args...); err != nil {
		e.Fatal(err)
	}
}

func (e *env) goLive(names ...string) {
	e.live = nil
	for _, name := range names {
		e.live = append(e.live, directory.Channel{Broadcast: name + ".hang", Still: "/api/stills/" + name + ".hang/1.jpg"})
	}
}

func (e *env) do(method, path string, header http.Header) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, Prefix+path, nil)
	for name, values := range header {
		r.Header[name] = values
	}
	w := httptest.NewRecorder()
	e.mux.ServeHTTP(w, r)
	return w
}

// head reads a page's head as a crawler does: each tag once, by its name or property.
func (e *env) head(path string) map[string]string {
	e.Helper()
	w := e.do(http.MethodGet, path, nil)
	if w.Code != http.StatusOK {
		e.Fatalf("%s: %d %s", path, w.Code, w.Body)
	}
	return parseHead(e.T, w.Body.Bytes())
}

func parseHead(t *testing.T, page []byte) map[string]string {
	t.Helper()
	doc, err := html.Parse(bytes.NewReader(page))
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]string{}
	add := func(key, value string) {
		// The theme colour has one tag for light and one for dark.
		if _, twice := found[key]; twice && key != "theme-color" {
			t.Errorf("%s is there twice", key)
		}
		found[key] = value
	}
	scripts := 0
	for n := range doc.Descendants() {
		if n.Type != html.ElementNode {
			continue
		}
		attr := map[string]string{}
		for _, a := range n.Attr {
			attr[a.Key] = a.Val
		}
		switch n.Data {
		case "title":
			add("title", n.FirstChild.Data)
		case "link":
			if attr["rel"] == "canonical" {
				add("canonical", attr["href"])
			}
		case "meta":
			if key := attr["name"] + attr["property"]; key != "" {
				add(key, attr["content"])
			}
		case "script":
			scripts++
		}
	}
	if scripts != 2 {
		t.Errorf("the page has %d scripts, want its own 2", scripts)
	}
	return found
}

func (e *env) want(path string, want map[string]string) {
	e.Helper()
	got := e.head(path)
	for key, value := range want {
		if got[key] != value {
			e.Errorf("%s: %s = %q, want %q", path, key, got[key], value)
		}
	}
	if got["title"] != got["og:title"] || got["description"] != got["og:description"] || got["canonical"] != got["og:url"] {
		e.Errorf("%s: the tags disagree: %v", path, got)
	}
}

// plain checks that an address gets the entry exactly as it was built.
func (e *env) plain(paths ...string) {
	e.Helper()
	for _, path := range paths {
		if w := e.do(http.MethodGet, path, nil); w.Code != http.StatusOK || !bytes.Equal(w.Body.Bytes(), e.entry) {
			e.Errorf("%s: %d, not the plain entry: %v", path, w.Code, parseHead(e.T, w.Body.Bytes()))
		}
	}
}

func TestCards(t *testing.T) {
	e := newEnv(t)
	e.want("/@alice", map[string]string{
		"title": "Alice on Zaal", "description": "Runs and chat.", "canonical": origin + "/@alice",
		"og:image": origin + "/api/avatars/alice/0123456789abcdef.png", "twitter:card": "summary",
	})
	e.want("/@plain/", map[string]string{
		"title": "plain on Zaal", "canonical": origin + "/@plain",
		"og:image": origin + "/assets/og.png", "twitter:card": "summary_large_image",
	})
	offline := map[string]string{
		"title": "Alice on Zaal", "canonical": origin + "/watch/alice", "og:image": origin + "/assets/og.png",
		"description": "Watch Alice's live streams and past broadcasts on Zaal.",
	}
	e.want("/watch/alice", offline)
	e.goLive("alice")
	e.want("/watch/alice", map[string]string{
		"title": "Speedrun night · Alice on Zaal", "description": "Alice is live on Zaal. Category: Chess.",
		"canonical": origin + "/watch/alice", "og:image": origin + "/api/stills/alice.hang/1.jpg",
	})
	e.live, e.liveErr = nil, errors.New("relay down")
	e.want("/watch/alice", offline)
	e.want("/watch/alice/recordings/"+rec, map[string]string{
		"title":       "Old run · Alice on Zaal",
		"description": "A past broadcast by Alice, streamed on 5 December 2026. Category: Go.",
		"canonical":   origin + "/watch/alice/recordings/" + rec,
		"og:image":    origin + "/api/vods/alice.hang/" + rec + "/poster.jpg",
	})
	e.want("/clips/"+clipID, map[string]string{
		"title": "The save · Alice on Zaal", "description": "A 30 s clip of Alice, made by dave.",
		"canonical": origin + "/clips/" + clipID, "og:image": origin + "/api/clips/" + clipID + "/poster.jpg",
	})
}

func TestMatureChannelsHaveNoPicture(t *testing.T) {
	e := newEnv(t)
	e.goLive("mature")
	for _, path := range []string{"/@mature", "/watch/mature", "/watch/mature/recordings/" + rec, "/clips/mature-clip-"} {
		e.want(path, map[string]string{"og:image": origin + "/assets/og.png", "twitter:card": "summary_large_image"})
		if body := e.do(http.MethodGet, path, nil).Body.String(); strings.Contains(body, "/api/") {
			t.Errorf("%s names a picture", path)
		}
	}
	e.want("/watch/mature", map[string]string{
		"description": "mature is live on Zaal. Category: Chess. mature marked this channel as for adults.",
	})
}

func TestNothingToShowIsThePlainEntry(t *testing.T) {
	e := newEnv(t)
	e.goLive("probe")
	e.clips["orphan-clip-"] = &vod.Clip{ID: "orphan-clip-", Broadcast: "nobody.hang", Title: "Secret", By: "dave"}
	e.plain(
		"/@nobody", "/@dave", "/@Alice", "/@al", "/@alice%2Fx", "/@%3Cscript%3E",
		"/watch/nobody", "/watch/dave", "/watch/probe", "/watch/Alice", "/watch/alice/other",
		"/watch/nobody/recordings/"+rec, "/watch/plain/recordings/"+rec, "/watch/alice/recordings/20261205T000000Z",
		"/clips/AAAAAAAAAAAA", "/clips/orphan-clip-", "/clips/", "/", "/account?email=x",
	)
}

func TestOnlyAValidPositionIsKept(t *testing.T) {
	e := newEnv(t)
	base := "/watch/alice/recordings/" + rec
	e.want(base+"?t=45&utm_source=x&token=secret", map[string]string{"canonical": origin + base + "?t=45"})
	for _, query := range []string{"t=-1", "t=0", "t=4.5", "t=1e9", "t=12345678", "t=%22%3E", "recording=other&broadcast=mallory.hang"} {
		e.want(base+"?"+query, map[string]string{"canonical": origin + base})
	}
	// The query form of a recording is the same recording, and a position means nothing live.
	e.want("/watch/alice?recording="+rec+"&t=9", map[string]string{"canonical": origin + base + "?t=9"})
	e.want("/watch/alice?t=45&token=secret", map[string]string{"canonical": origin + "/watch/alice"})
	e.want("/clips/"+clipID+"?t=45&token=secret", map[string]string{"canonical": origin + "/clips/" + clipID})
	e.plain("/watch/alice?recording=%3Cscript%3E")
	for _, path := range []string{base, "/@alice", "/watch/alice", "/clips/" + clipID, "/@nobody"} {
		if body := e.do(http.MethodGet, path+"?token=secret", nil).Body.String(); strings.Contains(body, "secret") {
			t.Errorf("%s repeats its query", path)
		}
	}
}

func TestTextIsEscaped(t *testing.T) {
	e := newEnv(t)
	e.goLive("alice")
	e.exec("UPDATE channel_info SET title = $1, category = $1, about = $1", nasty)
	e.recordings["alice.hang"].Title = nasty
	e.clips[clipID].Title = nasty
	// parseHead counts the scripts.
	e.want("/@alice", map[string]string{"description": nasty})
	for _, path := range []string{"/watch/alice", "/watch/alice/recordings/" + rec, "/clips/" + clipID} {
		e.want(path, map[string]string{"title": nasty + " · Alice on Zaal"})
	}
	e.exec("UPDATE channel_info SET about = $1", strings.Repeat("é", 1000))
	if got := []rune(e.head("/@alice")["description"]); len(got) != maxDescription || got[maxDescription-1] != '…' {
		t.Errorf("a long description has %d characters", len(got))
	}
}

func TestTheRequestDoesNotNameTheSite(t *testing.T) {
	e := newEnv(t)
	r := httptest.NewRequest(http.MethodGet, "http://evil.example"+Prefix+"/@alice", nil)
	for _, name := range []string{"X-Forwarded-Host", "X-Forwarded-Proto", "X-Original-Host", "Forwarded", "Origin", "Referer"} {
		r.Header.Set(name, "host=evil.example")
	}
	w := httptest.NewRecorder()
	e.mux.ServeHTTP(w, r)
	if strings.Contains(w.Body.String(), "evil") || !strings.Contains(w.Body.String(), origin+"/@alice") {
		t.Errorf("the card follows the request's host:\n%s", w.Body)
	}
}

func TestCacheHeaders(t *testing.T) {
	e := newEnv(t)
	for _, path := range []string{"/@alice", "/@nobody"} {
		w := e.do(http.MethodGet, path, nil)
		etag := w.Header().Get("ETag")
		if w.Header().Get("Cache-Control") != "no-cache" || w.Header().Get("Content-Type") != "text/html; charset=utf-8" ||
			etag == "" || w.Header().Get("Last-Modified") != "" || w.Header().Get("Set-Cookie") != "" {
			t.Errorf("%s: %v", path, w.Header())
		}
		if w := e.do(http.MethodGet, path, http.Header{"If-None-Match": {etag}}); w.Code != http.StatusNotModified {
			t.Errorf("%s again: %d", path, w.Code)
		}
		if w := e.do(http.MethodHead, path, nil); w.Code != http.StatusOK || w.Body.Len() != 0 {
			t.Errorf("HEAD %s: %d, %d bytes", path, w.Code, w.Body.Len())
		}
	}
	alice := e.do(http.MethodGet, "/@alice", nil).Header().Get("ETag")
	if e.do(http.MethodGet, "/@plain", nil).Header().Get("ETag") == alice {
		t.Error("two pages share an ETag")
	}
	e.exec("UPDATE channel_info SET about = 'New'")
	if w := e.do(http.MethodGet, "/@alice", http.Header{"If-None-Match": {alice}}); w.Code != http.StatusOK {
		t.Errorf("a changed card: %d", w.Code)
	}
}

func TestANewBuildIsServedAtOnce(t *testing.T) {
	e := newEnv(t)
	e.head("/@alice")
	next := bytes.Replace(e.entry, []byte("/src/app.tsx"), []byte("/assets/index-new.js"), 1)
	if err := os.WriteFile(e.h.cfg.Entry, next, 0o600); err != nil {
		t.Fatal(err)
	}
	if body := e.do(http.MethodGet, "/@alice", nil).Body.String(); !strings.Contains(body, "/assets/index-new.js") || !strings.Contains(body, "Alice on Zaal") {
		t.Error("served the old build")
	}
}

func TestFailuresLeaveThePageToTheFront(t *testing.T) {
	failed := func(e *env, what string) {
		e.Helper()
		w := e.do(http.MethodGet, "/@alice", nil)
		if w.Code != http.StatusServiceUnavailable || w.Header().Get("Cache-Control") != "no-store" || strings.Contains(w.Body.String(), "lice") {
			e.Errorf("%s: %d %v %s", what, w.Code, w.Header(), w.Body)
		}
	}
	t.Run("entry", func(t *testing.T) {
		e := newEnv(t)
		// An older build without the marks, then none, as in the middle of a deploy.
		if err := os.WriteFile(e.h.cfg.Entry, []byte("<!doctype html><title>x</title>"), 0o600); err != nil {
			t.Fatal(err)
		}
		failed(e, "no marks")
		if err := os.Remove(e.h.cfg.Entry); err != nil {
			t.Fatal(err)
		}
		failed(e, "no file")
	})
	t.Run("busy", func(t *testing.T) {
		e := newEnv(t)
		for range slots {
			e.h.busy <- struct{}{}
		}
		failed(e, "busy")
	})
	t.Run("slow", func(t *testing.T) {
		e := newEnv(t)
		tx, err := e.pool.Begin(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(context.Background()) }()
		if _, err := tx.Exec(t.Context(), "LOCK TABLE users"); err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		failed(e, "slow")
		if took := time.Since(start); took > 3*time.Second {
			t.Errorf("took %v", took)
		}
	})
	t.Run("database", func(t *testing.T) {
		e := newEnv(t)
		e.pool.Close()
		failed(e, "database")
	})
	t.Run("relay", func(t *testing.T) {
		e := newEnv(t)
		release := make(chan struct{})
		defer close(release)
		e.h.cfg.Live = func(context.Context) ([]directory.Channel, error) { <-release; return nil, nil }
		e.want("/watch/alice", map[string]string{"title": "Alice on Zaal"})
	})
}

func TestThePlainEntryHasABrandedCard(t *testing.T) {
	e := newEnv(t)
	head := parseHead(t, e.entry)
	for _, key := range []string{"title", "description", "og:title", "og:description", "og:image", "twitter:card"} {
		if head[key] == "" {
			t.Errorf("web/index.html has no %s", key)
		}
	}
	if !strings.HasSuffix(head["og:image"], "/assets/og.png") {
		t.Errorf("og:image = %q", head["og:image"])
	}
	// It is every address's page, so it cannot name one.
	if head["canonical"]+head["og:url"] != "" {
		t.Error("web/index.html names an address")
	}
	if _, err := os.Stat("../../site/assets/og.png"); err != nil {
		t.Error(err)
	}
}

func getURL(t *testing.T, method, address string, header http.Header) (*http.Response, string) {
	t.Helper()
	u, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.DefaultClient.Do((&http.Request{Method: method, URL: u, Header: header}).WithContext(t.Context()))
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
