package events_test

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

// Run the history migration twice to check that the second pass is a no-op.
var historyDB = pgtest.NewTemplate(auth.Migrate, events.Migrate, events.Migrate)

func TestMain(m *testing.M) { historyDB.Run(m) }

func broker(t *testing.T, args ...string) *nats.Conn {
	t.Helper()
	bin := os.Getenv("NATS_SERVER_BIN")
	if bin == "" {
		bin = "../../../.tools/bin/nats-server"
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	l.Close()
	cmd := exec.Command(bin, append([]string{"-a", "127.0.0.1", "-p", strings.TrimPrefix(addr, "127.0.0.1:")}, args...)...)
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	deadline := time.Now().Add(5 * time.Second)
	for {
		nc, err := nats.Connect("nats://" + addr)
		if err == nil {
			t.Cleanup(nc.Close)
			return nc
		}
		if time.Now().After(deadline) {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

type history struct {
	t     *testing.T
	db    *pgxpool.Pool
	mux   *http.ServeMux
	users map[string]*auth.User
}

func newHistory(t *testing.T) *history {
	t.Helper()
	h := &history{t: t, db: historyDB.Pool(t), mux: http.NewServeMux(), users: map[string]*auth.User{}}
	for name, role := range map[string]auth.Role{"alice": auth.Streamer, "bob": auth.Admin, "viewer": auth.Viewer, "mod": auth.Moderator} {
		u := &auth.User{Name: name, Role: role}
		if err := h.db.QueryRow(t.Context(), "INSERT INTO users(email,name,password_hash,role) VALUES($1,$2,'x',$3) RETURNING id",
			name+"@example.com", name, role).Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		h.users[name] = u
	}
	events.Routes(h.mux, h.db, func(r *http.Request) (*auth.User, error) { return h.users[r.Header.Get("X-Test-User")], nil })
	return h
}

func (h *history) get(user, query string, status int) []events.Event {
	h.t.Helper()
	req := httptest.NewRequest("GET", "/api/channel/events"+query, nil)
	req.Header.Set("X-Test-User", user)
	w := httptest.NewRecorder()
	h.mux.ServeHTTP(w, req)
	if w.Code != status {
		h.t.Fatalf("%s %s: %d %s, want %d", user, query, w.Code, w.Body, status)
	}
	var got struct{ Events []events.Event }
	if status == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || got.Events == nil {
			h.t.Fatalf("%s: %v", w.Body, err)
		}
	}
	return got.Events
}

func TestPublishedEventsAreKept(t *testing.T) {
	h := newHistory(t)
	nc := broker(t)
	sub, err := nc.SubscribeSync("events." + h.users["alice"].ID)
	if err != nil {
		t.Fatal(err)
	}
	publish := events.New(nc, events.Record(h.db))
	publish(h.users["alice"].ID, "follow", "River")
	// A follower who hid their name is published, and so kept, without it.
	publish(h.users["alice"].ID, "follow", "")
	publish.DeckChanged(h.users["alice"].ID)
	// A vote goes out live only: a poll without its question is not history.
	publish(h.users["alice"].ID, "poll", "")

	got := h.get("alice", "", 200)
	if len(got) != 3 {
		t.Fatalf("kept %+v", got)
	}
	// Newest first, and the same records the live path carried.
	for i := 2; i >= 0; i-- {
		msg, err := sub.NextMsg(time.Second)
		if err != nil {
			t.Fatal(err)
		}
		var live events.Event
		if err := json.Unmarshal(msg.Data, &live); err != nil || live != got[i] {
			t.Fatalf("live %+v, kept %+v, %v", live, got[i], err)
		}
	}
	if msg, err := sub.NextMsg(time.Second); err != nil || !strings.Contains(string(msg.Data), `"poll"`) {
		t.Fatal("the vote still goes out live", err)
	}
	if got[0].Type != "deck.changed" || got[1].Value != "" || got[2].Value != "River" {
		t.Fatalf("kept %+v", got)
	}
	// The copy for helpers' deck feeds is not a second event.
	var rows int
	if err := h.db.QueryRow(t.Context(), "SELECT count(*) FROM channel_events").Scan(&rows); err != nil || rows != 3 {
		t.Fatal(rows, err)
	}
}

func TestHistoryPagesAndAccess(t *testing.T) {
	h := newHistory(t)
	record := events.Record(h.db)
	now := time.Now()
	for i := range 60 {
		kind := "follow"
		if i%10 == 0 {
			kind = "clip"
		}
		record(h.users["alice"].ID, events.Event{ID: strconv.Itoa(i), At: now.Add(time.Duration(i) * time.Microsecond).UnixMicro(), Type: kind})
	}
	record(h.users["bob"].ID, events.Event{ID: "bobs", At: now.UnixMicro(), Type: "poll", Value: "Which?"})

	first := h.get("alice", "", 200)
	if len(first) != 50 || first[0].ID != "59" || first[49].ID != "10" {
		t.Fatalf("first page %d %+v", len(first), first)
	}
	rest := h.get("alice", "?before="+strconv.FormatInt(first[49].At, 10), 200)
	if len(rest) != 10 || rest[0].ID != "9" || rest[9].ID != "0" {
		t.Fatalf("second page %+v", rest)
	}
	if clips := h.get("alice", "?type=clip", 200); len(clips) != 6 || clips[0].ID != "50" {
		t.Fatalf("clips %+v", clips)
	}
	if older := h.get("alice", "?type=clip&before="+strconv.FormatInt(first[49].At, 10), 200); len(older) != 1 || older[0].ID != "0" {
		t.Fatalf("older clips %+v", older)
	}
	if own := h.get("bob", "", 200); len(own) != 1 || own[0].ID != "bobs" {
		t.Fatalf("bob sees %+v", own)
	}
	if both := h.get("alice", "?type=clip&type=follow&before="+strconv.FormatInt(first[49].At, 10), 200); len(both) != 10 {
		t.Fatalf("both types %+v", both)
	}
	if none := h.get("alice", "?type=raid.in&type=raid.out", 200); len(none) != 0 {
		t.Fatalf("raids %+v", none)
	}
	h.get("alice", "?before=yesterday", 400)
	h.get("", "", 401)
	h.get("viewer", "", 403)
	h.get("mod", "", 403)
}

func TestPrune(t *testing.T) {
	h := newHistory(t)
	record := events.Record(h.db)
	for id, age := range map[string]time.Duration{"old": events.Keep + time.Hour, "young": events.Keep - time.Hour} {
		record(h.users["alice"].ID, events.Event{ID: id, At: time.Now().Add(-age).UnixMicro(), Type: "follow"})
	}
	if err := events.Prune(t.Context(), h.db); err != nil {
		t.Fatal(err)
	}
	if got := h.get("alice", "", 200); len(got) != 1 || got[0].ID != "young" {
		t.Fatalf("after pruning %+v", got)
	}
}
