package main

import (
	"crypto/tls"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const home = "https://relay.example.com/"

// fixture is a relay whose parts can be taken away. Its public listener has the test
// certificate of net/http/httptest, which is for example.com.
type fixture struct {
	relay
	nodes        string
	originStatus int
	publicServer *httptest.Server
	authServer   *httptest.Server
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	f := &fixture{originStatus: http.StatusOK}
	serve := func(h http.HandlerFunc) *httptest.Server {
		s := httptest.NewServer(h)
		t.Cleanup(s.Close)
		return s
	}
	ok := func(http.ResponseWriter, *http.Request) {}
	f.publicServer = httptest.NewTLSServer(http.HandlerFunc(ok))
	t.Cleanup(f.publicServer.Close)
	f.authServer = serve(ok)
	internal := serve(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, f.nodes) })
	origin := serve(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(f.originStatus) })

	address := func(s *httptest.Server) string { return s.Listener.Addr().String() }
	f.host, f.home, f.originHealth = "example.com", home, origin.URL+"/health"
	f.public, f.auth, f.internal = address(f.publicServer), address(f.authServer), address(internal)
	f.client = f.newClient()
	trusted := f.publicServer.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	f.client.Transport.(*http.Transport).TLSClientConfig = &tls.Config{RootCAs: trusted}
	return f
}

func nodes(homeUp, originUp bool) string {
	links := map[bool]string{true: `[{"id":0}]`, false: `[]`}
	return fmt.Sprintf(`{"nodes":[{"node":"https://eu.example.com/","connections":%s},{"node":%q,"connections":%s}]}`,
		links[originUp], home, links[homeUp])
}

func TestHealth(t *testing.T) {
	for _, tt := range []struct {
		name   string
		nodes  string
		change func(*fixture)
		want   string
	}{
		{name: "linked to both", nodes: nodes(true, true)},
		{name: "the origin is lost", nodes: nodes(true, false)},
		{name: "through a healthy origin only", nodes: nodes(false, true)},
		{name: "through an origin without home", nodes: nodes(false, true),
			change: func(f *fixture) { f.originStatus = http.StatusServiceUnavailable }, want: "origin is unhealthy"},
		{name: "no links", nodes: nodes(false, false), want: "no link to the home relay"},
		{name: "an origin relay without home", nodes: nodes(false, true),
			change: func(f *fixture) { f.originHealth = "" }, want: "no link to the home relay"},
		{name: "the relay is down", nodes: nodes(true, true),
			change: func(f *fixture) { f.publicServer.Close() }, want: "the relay does not answer"},
		{name: "its certificate is for another name", nodes: nodes(true, true),
			change: func(f *fixture) { f.host = "other.example.org" }, want: "the relay does not answer"},
		{name: "the auth server is down", nodes: nodes(true, true),
			change: func(f *fixture) { f.authServer.Close() }, want: "the auth server does not answer"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			f.nodes = tt.nodes
			if tt.change != nil {
				tt.change(f)
			}
			w := httptest.NewRecorder()
			f.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/health", nil))
			status, body := http.StatusOK, "ok"
			if tt.want != "" {
				status, body = http.StatusServiceUnavailable, tt.want
			}
			if w.Code != status || !strings.Contains(w.Body.String(), body) {
				t.Errorf("got %d %q, want %d %q", w.Code, w.Body, status, body)
			}
		})
	}
}

func TestAResultServesEveryoneForASecond(t *testing.T) {
	f := newFixture(t)
	f.nodes = nodes(true, true)
	ask := func() int {
		w := httptest.NewRecorder()
		f.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/health", nil))
		return w.Code
	}
	if got := ask(); got != http.StatusOK {
		t.Fatalf("got %d", got)
	}
	f.nodes = nodes(false, false)
	if got := ask(); got != http.StatusOK {
		t.Errorf("got %d within the second, want the earlier 200", got)
	}
	f.checked = f.checked.Add(-2 * time.Second)
	if got := ask(); got != http.StatusServiceUnavailable {
		t.Errorf("got %d after it, want 503", got)
	}
}
