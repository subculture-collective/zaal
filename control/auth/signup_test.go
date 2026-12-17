package auth_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

func TestSignupPause(t *testing.T) {
	marker := filepath.Join(t.TempDir(), "pause")
	e := newEnv(t, func(cfg *auth.Config) { cfg.SignupPauseFile = marker })
	c := e.client(t)
	status := func(open bool) {
		t.Helper()
		r := c.get("/api/auth/sign-up/status")
		expect(t, "signup status", r, http.StatusOK)
		if r.body["open"] != open || r.header.Get("Cache-Control") != "no-store" {
			t.Fatalf("status = %v, cache = %q", r.body, r.header.Get("Cache-Control"))
		}
	}
	status(true)
	body := map[string]string{"email": "viewer@example.com", "name": "viewer", "password": password, "birth_date": "2000-01-31"}
	expect(t, "open", c.post("/api/auth/sign-up", body), http.StatusAccepted)
	first := token(t, e.mail.last(t), "verify")
	if err := os.WriteFile(marker, nil, 0600); err != nil {
		t.Fatal(err)
	}
	status(false)
	expect(t, "paused duplicate", c.post("/api/auth/sign-up", body), http.StatusServiceUnavailable)
	other := map[string]string{"email": "next@example.com", "name": "next", "password": password, "birth_date": "2000-01-31"}
	expect(t, "paused new", c.post("/api/auth/sign-up", other), http.StatusServiceUnavailable)
	var count int
	if err := e.db.QueryRow(t.Context(), "SELECT count(*) FROM users").Scan(&count); err != nil || count != 1 || e.mail.count() != 1 {
		t.Fatalf("while paused: users=%d, emails=%d, err=%v", count, e.mail.count(), err)
	}
	verified := c.post("/api/auth/verify-email", map[string]string{"token": first})
	expect(t, "verify pending", verified, http.StatusOK)
	if verified.body["role"] != "viewer" {
		t.Fatal("unexpected role")
	}
	expect(t, "no stream key", c.get("/api/stream-key"), http.StatusForbidden)
	expect(t, "logout", c.post("/api/auth/sign-out", nil), http.StatusNoContent)
	expect(t, "login", c.post("/api/auth/sign-in", body), http.StatusOK)
	expect(t, "recover", c.post("/api/auth/password-reset", map[string]string{"email": body["email"]}), http.StatusAccepted)
	token(t, e.mail.last(t), "reset")
	if err := os.Remove(marker); err != nil {
		t.Fatal(err)
	}
	status(true)
	expect(t, "reopened", c.post("/api/auth/sign-up", other), http.StatusAccepted)
}

func TestSignupProxyClients(t *testing.T) {
	e := newEnv(t, func(cfg *auth.Config) { cfg.TrustProxy = true })
	c := e.client(t)
	check := func(addr string) reply {
		return c.do(http.MethodPost, "/api/auth/sign-up", map[string]string{}, "X-Forwarded-For", addr)
	}
	for range 30 {
		expect(t, "invalid signup", check("192.0.2.1"), http.StatusBadRequest)
	}
	expect(t, "same client", check("192.0.2.3, 192.0.2.1"), http.StatusTooManyRequests)
	expect(t, "other client", check("192.0.2.1, 192.0.2.2"), http.StatusBadRequest)
}

func TestSignupMailBudget(t *testing.T) {
	var sent atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		sent.Add(1)
		w.WriteHeader(http.StatusCreated)
	}))
	defer provider.Close()
	e := newEnv(t, func(cfg *auth.Config) { cfg.Mailer = &auth.Brevo{BaseURL: provider.URL} })
	c := e.client(t)
	signup := func(i int) reply {
		name := fmt.Sprintf("viewer%d", i)
		return c.post("/api/auth/sign-up", map[string]string{"email": name + "@example.com", "name": name, "password": password, "birth_date": "2000-01-01"})
	}
	for i := range 20 {
		expect(t, "signup", signup(i), http.StatusAccepted)
	}
	blocked := signup(20)
	expect(t, "global cap", blocked, http.StatusTooManyRequests)
	if blocked.header.Get("Retry-After") == "" {
		t.Fatal("missing retry interval")
	}
	expect(t, "resend", c.post("/api/auth/sign-in", map[string]string{"email": "viewer0@example.com", "password": password}), http.StatusTooManyRequests)
	var n int
	if err := e.db.QueryRow(t.Context(), "SELECT count(*) FROM users").Scan(&n); err != nil || n != 20 || sent.Load() != 20 {
		t.Fatalf("after limit: users=%d, emails=%d, err=%v", n, sent.Load(), err)
	}
	expect(t, "reset", c.post("/api/auth/password-reset", map[string]string{"email": "viewer1@example.com"}), http.StatusAccepted)
	if sent.Load() != 21 {
		t.Fatal("signup cap blocked password recovery")
	}
}

func TestSignupExpiredLink(t *testing.T) {
	e := newEnv(t)
	c := e.client(t)
	body := map[string]string{"email": "viewer@example.com", "name": "viewer", "password": password, "birth_date": "2000-01-31"}
	expect(t, "signup", c.post("/api/auth/sign-up", body), http.StatusAccepted)
	if _, err := e.db.Exec(t.Context(), "UPDATE email_tokens SET expires_at = now() - interval '1 minute'"); err != nil {
		t.Fatal(err)
	}
	expect(t, "expired link", c.post("/api/auth/verify-email", map[string]string{"token": token(t, e.mail.last(t), "verify")}), http.StatusBadRequest)
	expect(t, "anonymous", c.get("/api/me"), http.StatusUnauthorized)
}
