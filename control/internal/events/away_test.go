package events_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/internal/events"
)

type away struct {
	Events []events.Event
	Seen   int64
	Unread int
}

func (h *history) away(user string) away {
	h.t.Helper()
	req := httptest.NewRequest("GET", "/api/channel/events/away", nil)
	req.Header.Set("X-Test-User", user)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)
	var got away
	if err := json.Unmarshal(w.Body.Bytes(), &got); w.Code != http.StatusOK || err != nil || got.Events == nil {
		h.t.Fatalf("%s: %d %s %v", user, w.Code, w.Body, err)
	}
	return got
}

func (h *history) seen(user, body, site string, status int) {
	h.t.Helper()
	req := httptest.NewRequest("PUT", "/api/channel/events/seen", strings.NewReader(body))
	req.Header.Set("X-Test-User", user)
	req.Header.Set("Sec-Fetch-Site", site)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)
	if w.Code != status {
		h.t.Fatalf("%s %s: %d %s, want %d", user, body, w.Code, w.Body, status)
	}
}

func mark(at int64) string { return `{"at":` + strconv.FormatInt(at, 10) + `}` }

func TestAwayListsWhatOthersDidAndRemembersWhatWasSeen(t *testing.T) {
	h := newHistory(t)
	record := events.Record(h.db)
	start := time.Now().Add(-time.Hour).UnixMicro()
	for i, kind := range []string{"follow", "live", "raid.in", "raid.out", "redemption", "clip"} {
		record(h.users["alice"].ID, events.Event{ID: kind, At: start + int64(i), Type: kind})
	}

	got := h.away("alice")
	if got.Seen != 0 || got.Unread != 3 || len(got.Events) != 3 || got.Events[0].ID != "redemption" || got.Events[2].ID != "follow" {
		t.Fatalf("%+v", got)
	}
	if other := h.away("bob"); other.Unread != 0 || len(other.Events) != 0 {
		t.Fatalf("bob sees %+v", other)
	}

	h.seen("alice", mark(start+2), "same-origin", 204)
	// A device that is behind does not bring read events back.
	h.seen("alice", mark(start), "same-origin", 204)
	if got = h.away("alice"); got.Seen != start+2 || got.Unread != 1 || len(got.Events) != 3 {
		t.Fatalf("after looking %+v", got)
	}
	// A mark in the future counts as now.
	h.seen("alice", mark(time.Now().Add(24*time.Hour).UnixMicro()), "same-origin", 204)
	record(h.users["alice"].ID, events.Event{ID: "later", At: time.Now().Add(time.Second).UnixMicro(), Type: "follow"})
	if got = h.away("alice"); got.Unread != 1 || got.Events[0].ID != "later" {
		t.Fatalf("after a future mark %+v", got)
	}

	h.seen("alice", `{}`, "same-origin", 400)
	h.seen("alice", mark(start), "cross-site", 403)
	h.seen("", mark(start), "same-origin", 401)
	h.seen("viewer", mark(start), "same-origin", 403)
}

func TestAwayCountStops(t *testing.T) {
	h := newHistory(t)
	record := events.Record(h.db)
	now := time.Now().UnixMicro()
	for i := range 120 {
		record(h.users["alice"].ID, events.Event{ID: strconv.Itoa(i), At: now - int64(i), Type: "follow"})
	}
	if got := h.away("alice"); got.Unread != 100 || len(got.Events) != 50 {
		t.Fatalf("unread %d, listed %d", got.Unread, len(got.Events))
	}
}
