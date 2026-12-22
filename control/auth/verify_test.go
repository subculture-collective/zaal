package auth_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

// TestResendVerification covers a signed-in account whose address is not confirmed: chatd
// learns it from the moderator check, and the account page can mail a new link.
func TestResendVerification(t *testing.T) {
	e := newEnv(t)
	_, _ = e.as(t, "alice", auth.Streamer)
	c, bob := e.as(t, "bob", auth.Viewer)
	verified := func() bool {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"actor": bob["id"], "channel": "alice", "action": "check"})
		req := httptest.NewRequest("POST", "/internal/moderators", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		e.service.InternalHandler().ServeHTTP(w, req)
		var result struct{ Verified bool }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatalf("check: %d %s", w.Code, w.Body)
		}
		return result.Verified
	}
	if !verified() {
		t.Fatal("a confirmed address reads as unconfirmed")
	}
	expect(t, "resend when confirmed", c.post("/api/me/email/verify", nil), http.StatusConflict)

	if _, err := e.db.Exec(t.Context(), "UPDATE users SET email_verified_at=NULL WHERE id=$1", bob["id"]); err != nil {
		t.Fatal(err)
	}
	if verified() {
		t.Fatal("an unconfirmed address reads as confirmed")
	}
	if got := c.get("/api/me"); got.body["email_verified"] != false {
		t.Fatalf("me = %v", got.body)
	}
	sent := e.mail.count()
	expect(t, "resend", c.post("/api/me/email/verify", nil), http.StatusAccepted)
	if e.mail.count() != sent+1 || e.mail.last(t).To != "bob@example.com" {
		t.Fatalf("want one link to bob, got %d messages", e.mail.count()-sent)
	}
	expect(t, "open link", c.post("/api/auth/verify-email", map[string]string{"token": token(t, e.mail.last(t), "verify")}), http.StatusOK)
	if !verified() {
		t.Fatal("the link did not confirm the address")
	}
	expect(t, "signed out", e.client(t).post("/api/me/email/verify", nil), http.StatusUnauthorized)
}
