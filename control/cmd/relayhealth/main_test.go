package main

import (
	"crypto/ed25519"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/session"
)

const home = "https://relay.example.com/"

// fixture is a relay whose parts can be taken away. Its public listener has the test
// certificate of net/http/httptest, which is for example.com.
type fixture struct {
	relay
	nodes        string
	metrics      string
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
	internal := serve(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/metrics" {
			fmt.Fprint(w, f.metrics)
			return
		}
		fmt.Fprint(w, f.nodes)
	})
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

// Only controld's token opens /usage, and it tells nothing else of the relay's metrics.
func TestUsage(t *testing.T) {
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	b64 := base64.RawURLEncoding.EncodeToString
	write := func(name, text string) string {
		path := filepath.Join(t.TempDir(), name)
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	signer, err := session.LoadSigner(write("signing.jwk", fmt.Sprintf(`{"kty":"OKP","crv":"Ed25519","x":%q,"d":%q}`, b64(pub), b64(priv.Seed()))))
	if err != nil {
		t.Fatal(err)
	}
	viewer, _, err := signer.Sign(session.Claims{Subscribe: []string{"alice.hang"}, TTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	const usage = "moq_relay_sessions_connected{tier=\"\",state=\"active\"} 12\nmoq_relay_wire_tx_bytes_total{tier=\"\"} 3400\n"
	const page = "moq_relay_cache_used_bytes 5\n" + usage + "moq_relay_panics_total 0\n# EOF\n"
	good := "Bearer " + signer.UsageToken("example.com")
	for _, tt := range []struct {
		name, header, metrics string
		status                int
	}{
		{"controld", good, page, http.StatusOK},
		{"nobody", "", page, http.StatusUnauthorized},
		{"a viewer", "Bearer " + viewer, page, http.StatusUnauthorized},
		{"controld, for another relay", "Bearer " + signer.UsageToken("other.example.com"), page, http.StatusUnauthorized},
		{"a relay that prints half its metrics", good, usage, http.StatusBadGateway},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := newFixture(t)
			f.metrics = tt.metrics
			f.relayKey = write("public.jwk", fmt.Sprintf(`{"kty":"OKP","crv":"Ed25519","x":%q}`, b64(pub)))
			req := httptest.NewRequest(http.MethodGet, "/usage", nil)
			req.Header.Set("Authorization", tt.header)
			w := httptest.NewRecorder()
			f.usage(w, req)
			if w.Code != tt.status || tt.status == http.StatusOK && w.Body.String() != usage+"# EOF\n" {
				t.Errorf("got %d %q, want %d", w.Code, w.Body, tt.status)
			}
			if tt.status != http.StatusOK && strings.Contains(w.Body.String(), "12") {
				t.Errorf("a refusal says %q", w.Body)
			}
		})
	}
}
