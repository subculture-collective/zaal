package vod

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/follow"
)

func TestStreamerDecidesWhoClips(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	ctx := context.Background()
	if err := follow.Migrate(ctx, ct.pool); err != nil {
		t.Fatal(err)
	}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := ct.pool.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	if err := ct.pool.QueryRow(ctx, "INSERT INTO users (email, name, password_hash, role) VALUES ('a@example.com', 'Alice', 'x', 'streamer') RETURNING id").Scan(&ct.owner); err != nil {
		t.Fatal(err)
	}
	// as sends a request signed in as "viewer", "owner" or "other", or signed out with "".
	as := func(who, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if who != "" {
			req.Header.Set("Cookie", "__Host-session="+who)
		}
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		w := httptest.NewRecorder()
		ct.mux.ServeHTTP(w, req)
		return w
	}
	set := func(body string) {
		t.Helper()
		if w := as("owner", http.MethodPut, "/api/channel/clip-settings", body); w.Code != http.StatusOK {
			t.Fatalf("set %s: %d %s", body, w.Code, w.Body)
		}
	}
	// check asks both what the player is told and what making a clip does; "" is allowed.
	check := func(who, reason string) {
		t.Helper()
		var access struct {
			Allowed bool
			Reason  string
		}
		w := as(who, http.MethodGet, "/api/channels/alice/clip-access", "")
		if err := json.Unmarshal(w.Body.Bytes(), &access); err != nil {
			t.Fatal(err, w.Body)
		}
		if access.Allowed != (reason == "") || access.Reason != reason {
			t.Errorf("%q access = %+v, want reason %q", who, access, reason)
		}
		if who == "" {
			return
		}
		ct.now = ct.now.Add(time.Minute) // past the rate limit
		w = as(who, http.MethodPost, "/api/clips", `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
		switch {
		case reason == "" && w.Code != http.StatusCreated:
			t.Errorf("%q clip: %d %s", who, w.Code, w.Body)
		case reason != "" && (w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), reason)):
			t.Errorf("%q clip: %d %s, want 403 %q", who, w.Code, w.Body, reason)
		}
	}

	check("viewer", "")
	set(`{"enabled":false,"who":"everyone","follow_days":0}`)
	off := "clips are turned off on this channel"
	check("", off)
	check("viewer", off)
	check("owner", off)

	set(`{"enabled":true,"who":"moderators","follow_days":0}`)
	check("", "")
	check("viewer", "only moderators can clip this channel")
	check("owner", "")
	exec("INSERT INTO channel_moderators (channel_id, user_id) VALUES ($1, $2)", ct.owner, ct.other)
	check("other", "")

	set(`{"enabled":true,"who":"followers","follow_days":0}`)
	check("viewer", "only followers can clip this channel")
	check("other", "")
	exec("INSERT INTO follows (follower_id, channel_id, created_at) VALUES ($1, $2, $3)", ct.user, ct.owner, ct.now)
	check("viewer", "")
	set(`{"enabled":true,"who":"followers","follow_days":7}`)
	check("viewer", "only people who have followed for 7 days can clip this channel")
	exec("UPDATE follows SET created_at = $1", ct.now.Add(-8*24*time.Hour))
	check("viewer", "")

	for who, want := range map[string]int{"": http.StatusUnauthorized, "viewer": http.StatusForbidden} {
		if w := as(who, http.MethodPut, "/api/channel/clip-settings", `{"enabled":true,"who":"everyone"}`); w.Code != want {
			t.Errorf("%q sets: %d, want %d", who, w.Code, want)
		}
	}
	for _, body := range []string{`{"who":"nobody"}`, `{"who":"followers","follow_days":-1}`, `{"who":"followers","follow_days":3651}`, `x`} {
		if w := as("owner", http.MethodPut, "/api/channel/clip-settings", body); w.Code != http.StatusBadRequest {
			t.Errorf("set %s: %d", body, w.Code)
		}
	}
	var got clipSettings
	w := as("owner", http.MethodGet, "/api/channel/clip-settings", "")
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got != (clipSettings{true, clipsForFollowers, 7}) {
		t.Errorf("settings = %+v (%v)", got, err)
	}
}
