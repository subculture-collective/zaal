package history

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/qoe"
)

func TestPlayback(t *testing.T) {
	pool := historyDB.Pool(t)
	now := time.Now()
	// The latest stream is still on air, one ended an hour ago with nobody
	// watching, one is older than retention, and one is someone else's.
	for _, s := range []struct {
		broadcast, title string
		started, ended   time.Duration
	}{
		{"alice.hang", "Now", -10 * time.Minute, 0},
		{"alice.hang", "Quiet", -2 * time.Hour, -time.Hour},
		{"alice.hang", "Long ago", -30 * 24 * time.Hour, -30*24*time.Hour + time.Hour},
		{"bob.hang", "Bob's", -time.Hour, -time.Minute},
	} {
		var ended *time.Time
		if s.ended != 0 {
			at := now.Add(s.ended)
			ended = &at
		}
		if _, err := pool.Exec(t.Context(), `INSERT INTO broadcast_sessions (broadcast, started_at, seen_at, ended_at, title, category)
			VALUES ($1, $2, now(), $3, $4, '')`, s.broadcast, now.Add(s.started), ended, s.title); err != nil {
			t.Fatal(err)
		}
	}
	latency := int64(400)
	if err := qoe.NewDB(pool).Save(t.Context(), qoe.Batch{Session: "0123456789abcdef0123456789abcdef", Broadcast: "alice.hang",
		Events: []qoe.Event{{T: now.UnixMilli(), Type: "latency", Tier: "live", Ms: &latency, TargetMs: &latency}}}); err != nil {
		t.Fatal(err)
	}

	var user *auth.User
	mux := http.NewServeMux()
	Routes(mux, pool, func(*http.Request) (*auth.User, error) { return user, nil }, 14*24*time.Hour)
	get := func(want int) []stream {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/channel/playback", nil))
		if w.Code != want {
			t.Fatalf("status %d, want %d: %s", w.Code, want, w.Body)
		}
		var body struct{ Streams []stream }
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		return body.Streams
	}
	get(http.StatusUnauthorized)
	user = &auth.User{Name: "Alice", Role: auth.Viewer}
	get(http.StatusForbidden)

	user.Role = auth.Streamer
	got := get(http.StatusOK)
	if len(got) != 3 || got[0].Title != "Now" || got[2].Title != "Long ago" {
		t.Fatalf("%+v", got)
	}
	if p := got[0].Playback; p == nil || p.Viewers != 1 || p.MoQ != 1 || len(p.Tiers) != 1 || *p.Tiers[0].DelayP50 != 0.4 {
		t.Errorf("live stream: %+v", p)
	}
	if p := got[1].Playback; p == nil || p.Viewers != 0 || got[1].Expired {
		t.Errorf("quiet stream: %+v", got[1])
	}
	if !got[2].Expired || got[2].Playback != nil {
		t.Errorf("old stream: %+v", got[2])
	}
}
