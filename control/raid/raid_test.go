package raid

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/follow"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

var raidDB = pgtest.NewTemplate(auth.Migrate, follow.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { raidDB.Run(m) }

func TestRaid(t *testing.T) {
	pool := raidDB.Pool(t)
	add := func(name string) *auth.User {
		u := &auth.User{Name: name, Role: auth.Streamer}
		if err := pool.QueryRow(t.Context(), "INSERT INTO users(email,name,password_hash,role) VALUES($1,$2,'x','streamer') RETURNING id", name+"@example.com", name).Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		return u
	}
	source, target := add("Alice"), add("Bob")
	current := source
	rows := []directory.Channel{{Broadcast: "alice.hang", Viewers: 1}, {Broadcast: "bob.hang", Viewers: 99}}
	sent := map[string]string{}
	h := New(pool, func(*http.Request) (*auth.User, error) { return current, nil }, func(context.Context) ([]directory.Channel, error) { return rows, nil }, func(id, kind, value string) { sent[id+kind] = value })
	mux := http.NewServeMux()
	h.Routes(mux)
	call := func(method, suffix string, want int) {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/channel/raid"+suffix, nil))
		if w.Code != want {
			t.Fatalf("%s %s: %d %s", method, suffix, w.Code, w.Body)
		}
	}
	current = nil
	call("POST", "/bob", 403)
	current = source
	call("POST", "/alice", 400)
	call("POST", "/bob", 202)
	pending := h.pending[source.ID]
	if d := time.Until(pending.At); d > 10*time.Second || d < 9*time.Second {
		t.Fatal(d)
	}
	call("POST", "/bob", 409)
	call("DELETE", "", 204)
	h.fire(source, target.ID, pending)
	current = target
	call("PUT", "/settings/following", 204)
	current = source
	call("POST", "/bob", 409)
	if _, err := pool.Exec(t.Context(), "INSERT INTO follows(follower_id,channel_id) VALUES($1,$2)", target.ID, source.ID); err != nil {
		t.Fatal(err)
	}
	start := func() *countdown {
		call("POST", "/bob", 202)
		c := h.pending[source.ID]
		c.timer.Stop()
		return c
	}
	pending = start()
	current = target
	call("PUT", "/settings/none", 204)
	h.fire(source, target.ID, pending)
	call("PUT", "/settings/all", 204)
	current = source
	pending = start()
	rows = rows[:1]
	h.fire(source, target.ID, pending)
	if len(sent) != 0 || len(h.recent) != 0 {
		t.Fatal("cancelled, refused or offline raid fired")
	}
	rows = rows[:2]
	pending = start()
	rows[0].Viewers = 42
	h.fire(source, target.ID, pending)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/raids/alice.hang", nil))
	var latest countdown
	if err := json.Unmarshal(w.Body.Bytes(), &latest); err != nil || latest.Target != "bob" || !latest.At.Equal(pending.At) {
		t.Fatalf("handoff: %s", w.Body)
	}
	var got events.Raid
	if err := json.Unmarshal([]byte(sent[target.ID+"raid.in"]), &got); err != nil {
		t.Fatal(err)
	}
	if got != (events.Raid{From: "Alice", To: "bob", Viewers: 42}) || sent[source.ID+"raid.out"] != sent[target.ID+"raid.in"] {
		t.Fatalf("%+v %v", got, sent)
	}
}
