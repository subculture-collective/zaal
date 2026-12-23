package address

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

var proxyToken = strings.Repeat("ab", 32)

func configure(t *testing.T) Verifier {
	t.Helper()
	t.Setenv("ADDRESS_PROXY_TOKEN", proxyToken)
	t.Setenv("ADDRESS_PROXY_PEER", "127.0.0.1")
	t.Setenv("ADDRESS_EXCLUDE_CIDRS", "203.0.113.0/24,2001:db8:1::/48")
	t.Setenv("ADDRESS_MATCH_KEY", strings.Repeat("cd", 32))
	t.Setenv("ADDRESS_RECORD", "true")
	v, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func request(ip string) *http.Request {
	r := httptest.NewRequest("GET", "/api/chat/token", nil)
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("X-Zaal-Proxy-Token", proxyToken)
	r.Header.Set("CF-Connecting-IP", ip)
	r.Header.Set("X-Forwarded-For", ip)
	return r
}

func TestOptIn(t *testing.T) {
	r := request("192.0.2.1")
	for _, key := range []string{"ADDRESS_PROXY_PEER", "ADDRESS_PROXY_TOKEN", "ADDRESS_RECORD", "ADDRESS_EXCLUDE_CIDRS", "ADDRESS_MATCH_KEY"} {
		t.Setenv(key, "")
	}
	if v, err := FromEnv(); err != nil || v.Reliable(r) || v.Recording() {
		t.Fatal("default should be off")
	}
	configure(t)
	t.Setenv("ADDRESS_RECORD", "")
	if v, err := FromEnv(); err != nil || !v.Reliable(r) || v.Recording() || v.tag(r) != nil {
		t.Fatal("proxy check without recording")
	}
	for _, bad := range []struct{ key, value string }{
		{"ADDRESS_RECORD", "yes"}, {"ADDRESS_PROXY_PEER", "127.0.0.1/8"},
		{"ADDRESS_EXCLUDE_CIDRS", ""}, {"ADDRESS_EXCLUDE_CIDRS", "203.0.113.1/24,2001:db8::/32"},
		{"ADDRESS_EXCLUDE_CIDRS", "203.0.113.0/24"}, {"ADDRESS_EXCLUDE_CIDRS", "2001:db8::/32"},
		{"ADDRESS_PROXY_TOKEN", "short"}, {"ADDRESS_MATCH_KEY", ""}, {"ADDRESS_MATCH_KEY", proxyToken},
	} {
		configure(t)
		t.Setenv(bad.key, bad.value)
		v, err := FromEnv()
		if err == nil || v.Reliable(r) || v.Recording() || strings.Contains(err.Error(), proxyToken) {
			t.Errorf("did not safely disable on %s", bad.key)
		}
	}
}

func TestVerifiedExactAddress(t *testing.T) {
	v := configure(t)
	for _, pair := range [][2]string{
		{"192.0.2.1", "::ffff:192.0.2.1"},
		{"2001:db8::1", "2001:0db8:0:0:0:0:0:1"},
	} {
		r := request(pair[0])
		r.RemoteAddr = "[::ffff:127.0.0.1]:1234"
		r.Header.Set("X-Forwarded-For", pair[1])
		tag := v.tag(r)
		if len(tag) != 32 || !bytes.Equal(tag, v.tag(request(pair[1]))) || bytes.Equal(tag, v.tag(request("192.0.2.2"))) {
			t.Error("expected canonical exact match")
		}
	}
	if bytes.Equal(v.tag(request("2001:db8::1")), v.tag(request("2001:db8::2"))) {
		t.Fatal("matched an IPv6 subnet")
	}
}

func TestRejectUncertainPaths(t *testing.T) {
	v := configure(t)
	for _, ip := range []string{"", "unknown", "[2001:db8::1]", "192.0.2.1:80", "192.0.2.1/32", "::", "2001:db8::1%zone", "127.0.0.1", "::1", "::ffff:10.20.30.50", "10.20.30.200", "169.254.1.1", "fc00::1", "100.64.0.1", "224.0.0.1", "240.0.0.1", "203.0.113.9", "2001:db8:1::1"} {
		if v.Reliable(request(ip)) {
			t.Errorf("accepted %q", ip)
		}
	}
	for name, mutate := range map[string]func(*http.Request){
		"direct":          func(r *http.Request) { r.RemoteAddr = "192.0.2.1:80" },
		"malformed peer":  func(r *http.Request) { r.RemoteAddr = "127.0.0.1" },
		"no proof":        func(r *http.Request) { r.Header.Del("X-Zaal-Proxy-Token") },
		"forged proof":    func(r *http.Request) { r.Header.Set("X-Zaal-Proxy-Token", strings.Repeat("ef", 32)) },
		"duplicate proof": func(r *http.Request) { r.Header.Add("X-Zaal-Proxy-Token", proxyToken) },
		"no CF":           func(r *http.Request) { r.Header.Del("CF-Connecting-IP") },
		"no XFF":          func(r *http.Request) { r.Header.Del("X-Forwarded-For") },
		"multiple CF":     func(r *http.Request) { r.Header.Add("CF-Connecting-IP", "192.0.2.1") },
		"multiple XFF":    func(r *http.Request) { r.Header.Add("X-Forwarded-For", "192.0.2.2") },
		"chain":           func(r *http.Request) { r.Header.Set("X-Forwarded-For", "192.0.2.2, 192.0.2.1") },
		"conflict":        func(r *http.Request) { r.Header.Set("X-Forwarded-For", "192.0.2.2") },
		"forwarded":       func(r *http.Request) { r.Header.Set("Forwarded", "for=192.0.2.2") },
		"real IP":         func(r *http.Request) { r.Header.Set("X-Real-IP", "192.0.2.2") },
		"pseudo":          func(r *http.Request) { r.Header.Set("CF-Connecting-IPv6", "2001:db8::1") },
	} {
		r := request("192.0.2.1")
		mutate(r)
		if v.Reliable(r) || v.tag(r) != nil {
			t.Errorf("accepted %s", name)
		}
	}
}
