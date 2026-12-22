package events_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/events"
)

func TestTestAlerts(t *testing.T) {
	h := newHistory(t)
	nc := broker(t)
	sub, err := nc.SubscribeSync("events.*")
	if err != nil {
		t.Fatal(err)
	}
	events.TestAlertRoutes(h.mux, func(r *http.Request) (*auth.User, error) { return h.users[r.Header.Get("X-Test-User")], nil },
		events.New(nc, events.Record(h.db)))
	send := func(user, body string, status int, header ...string) {
		t.Helper()
		req := httptest.NewRequest("POST", "/api/channel/alerts/test", strings.NewReader(body))
		req.Header.Set("X-Test-User", user)
		req.Header.Set("Content-Type", "application/json")
		for i := 0; i+1 < len(header); i += 2 {
			req.Header.Set(header[i], header[i+1])
		}
		w := httptest.NewRecorder()
		h.mux.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s: %d %s, want %d", user, body, w.Code, w.Body, status)
		}
	}
	const follow = `{"type":"follow"}`
	send("", follow, 401)
	send("viewer", follow, 403)
	send("mod", follow, 403)
	send("alice", follow, 403, "Sec-Fetch-Site", "cross-site")
	send("alice", follow, 415, "Content-Type", "text/plain")
	send("alice", `{"type":"live"}`, 400)
	send("alice", `nope`, 400)

	receive := func(user string) events.Event {
		t.Helper()
		msg, err := sub.NextMsg(time.Second)
		if err != nil {
			t.Fatal(err)
		}
		var e events.Event
		if err := json.Unmarshal(msg.Data, &e); err != nil || msg.Subject != "events."+h.users[user].ID {
			t.Fatal(msg.Subject, err)
		}
		return e
	}
	send("alice", follow, 204)
	if e := receive("alice"); e.Type != "follow" || e.Value != "Test viewer" || !e.Test || e.ID == "" || e.At == 0 {
		t.Fatalf("%+v", e)
	}
	// One a second for each streamer.
	send("alice", follow, 429)
	send("bob", `{"type":"raid.in"}`, 204)
	var raid events.Raid
	if e := receive("bob"); e.Type != "raid.in" || !e.Test || json.Unmarshal([]byte(e.Value), &raid) != nil || raid.To != "bob" || raid.Viewers != 10 {
		t.Fatalf("%+v", e)
	}
	// A redemption says what it cost, which alert variants go by.
	time.Sleep(1100 * time.Millisecond)
	send("alice", `{"type":"redemption"}`, 204)
	if e := receive("alice"); e.Type != "redemption" || e.Amount != "100" || !e.Test {
		t.Fatalf("%+v", e)
	}
	// Nothing else went out, and the tests are not in the history.
	if msg, err := sub.NextMsg(100 * time.Millisecond); err == nil {
		t.Fatalf("unexpected %s", msg.Data)
	}
	if got := h.get("alice", "", 200); len(got) != 0 {
		t.Fatalf("kept %+v", got)
	}
}
