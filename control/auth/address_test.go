package auth_test

import (
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/address"
)

func TestAddressProxy(t *testing.T) {
	const status = "/api/admin/address-status"
	const chat = "/api/chat/token"
	proof := strings.Repeat("ab", 32)
	t.Setenv("ADDRESS_PROXY_PEER", "127.0.0.1")
	t.Setenv("ADDRESS_PROXY_TOKEN", proof)
	t.Setenv("ADDRESS_EXCLUDE_CIDRS", "203.0.113.0/24,2001:db8:1::/48")
	t.Setenv("ADDRESS_MATCH_KEY", strings.Repeat("cd", 32))
	t.Setenv("ADDRESS_RECORD", "true")
	v, err := address.FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	e := newEnv(t, func(cfg *auth.Config) {
		cfg.TrustProxy = true
		cfg.Addresses = v
		cfg.ChatTokenSecret = []byte(strings.Repeat("s", 32))
	})
	if err := address.Migrate(t.Context(), e.db); err != nil {
		t.Fatal(err)
	}

	// A local TLS front emulates the edge overwriting viewer-supplied headers,
	// then the trusted API proxy replacing XFF. Empty ip models a missing CF header.
	upstream, err := url.Parse(e.server.URL)
	if err != nil {
		t.Fatal(err)
	}
	front := func(ip string) string {
		server := httptest.NewTLSServer(&httputil.ReverseProxy{
			Transport: e.server.Client().Transport,
			Rewrite: func(p *httputil.ProxyRequest) {
				p.SetURL(upstream)
				h := p.Out.Header
				h.Set("X-Zaal-Proxy-Token", proof)
				h.Del("CF-Connecting-IP")
				if ip != "" {
					h.Set("CF-Connecting-IP", ip)
					h.Set("X-Forwarded-For", ip)
				}
			},
		})
		t.Cleanup(server.Close)
		return server.URL
	}
	trusted, missing, changed := front("::ffff:192.0.2.8"), front(""), front("2001:db8::5")
	admin, _ := e.as(t, "admin705", auth.Admin)
	viewer, user := e.as(t, "viewer705", auth.Viewer)
	uid := user["id"].(string)
	anon := e.client(t)
	anon.base, admin.base, viewer.base = trusted, trusted, trusted
	expect(t, "anonymous diagnostic", anon.get(status), 401)
	expect(t, "anonymous token", anon.get(chat), 401)
	expect(t, "viewer diagnostic", viewer.get(status), 403)
	channelMod := e.channelModerator(t)
	channelMod.base = trusted
	expect(t, "channel moderator diagnostic", channelMod.get(status), 403)
	for _, role := range []auth.Role{auth.Streamer, auth.Moderator} {
		if err := auth.SetRole(t.Context(), e.db, "viewer705@example.com", role); err != nil {
			t.Fatal(err)
		}
		expect(t, string(role), viewer.get(status), 403)
	}
	checkStatus := func(base string, reliable bool) {
		t.Helper()
		admin.base = base
		got := admin.get(status)
		expect(t, "diagnostic", got, 200)
		if got.header.Get("Cache-Control") != "no-store" || len(got.body) != 2 || got.body["reliable"] != reliable || got.body["recording_enabled"] != true {
			t.Fatal("unexpected diagnostic fields, caching or reliability")
		}
	}
	checkStatus(trusted, true)
	checkStatus(missing, false)
	checkStatus(e.server.URL, false)
	if err := auth.SetRole(t.Context(), e.db, "admin705@example.com", auth.Viewer); err != nil {
		t.Fatal(err)
	}
	admin.base = trusted
	expect(t, "demoted", admin.get(status), 403)
	count := func(want int) {
		t.Helper()
		var n int
		if err := e.db.QueryRow(t.Context(), "SELECT count(*) FROM address_observations").Scan(&n); err != nil || n != want {
			t.Fatalf("observations %d, want %d, error %v", n, want, err)
		}
	}
	spoof := func(base string) {
		t.Helper()
		viewer.base = base
		got := viewer.do("GET", chat, nil, "X-Forwarded-For", "192.0.2.3", "CF-Connecting-IP", "192.0.2.3", "X-Zaal-Proxy-Token", "forged")
		expect(t, "chat available", got, 200)
		if len(got.body) != 3 || got.body["token"] == nil || got.body["name"] == nil || got.body["expires_at"] == nil {
			t.Fatal("unexpected token fields")
		}
	}
	spoof(e.server.URL)
	spoof(missing)
	count(0)
	matches := func(verifier address.Verifier, ip string, want bool) {
		t.Helper()
		r := httptest.NewRequestWithContext(t.Context(), "GET", chat, nil)
		r.RemoteAddr = "127.0.0.1:4567"
		r.Header.Set("X-Zaal-Proxy-Token", proof)
		r.Header.Set("CF-Connecting-IP", ip)
		r.Header.Set("X-Forwarded-For", ip)
		got, err := verifier.Matches(r, e.db, uid)
		if err != nil || got != want {
			t.Fatalf("match %t, want %t, error %v", got, want, err)
		}
	}
	spoof(trusted)
	spoof(trusted)
	count(1)
	matches(v, "192.0.2.8", true)
	matches(v, "192.0.2.3", false)
	spoof(changed)
	count(1)
	matches(v, "192.0.2.8", false)
	matches(v, "2001:db8::5", true)
	t.Setenv("ADDRESS_MATCH_KEY", strings.Repeat("ef", 32))
	rotated, err := address.FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	matches(rotated, "2001:db8::5", false)
	if err := address.Prune(t.Context(), e.db); err != nil {
		t.Fatal(err)
	}
	count(1)
	if _, err := e.db.Exec(t.Context(), "UPDATE address_observations SET observed_at=now()-interval '24 hours'"); err != nil {
		t.Fatal(err)
	}
	matches(v, "2001:db8::5", false)
	if err := address.Prune(t.Context(), e.db); err != nil {
		t.Fatal(err)
	}
	count(0)
	spoof(trusted)
	count(1)
	if _, err := e.db.Exec(t.Context(), "DELETE FROM users WHERE id=$1", uid); err != nil {
		t.Fatal(err)
	}
	count(0)
	if _, err := e.db.Exec(t.Context(), "DROP TABLE address_observations"); err != nil {
		t.Fatal(err)
	}
	expect(t, "storage unavailable", admin.get(chat), 200)
}
