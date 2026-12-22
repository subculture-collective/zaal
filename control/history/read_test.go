package history

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
)

// get asks the history routes as u and decodes a 200 into out.
func (ht *historyTest) get(u *auth.User, path string, out any) int {
	ht.t.Helper()
	mux := http.NewServeMux()
	ht.r.Routes(mux, func(*http.Request) (*auth.User, error) { return u, nil })
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
	if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
		ht.t.Fatalf("%s: cache %q", path, got)
	}
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), out); err != nil {
			ht.t.Fatal(err)
		}
	}
	return w.Code
}

// stored adds a broadcast that ran for length from start+offset, without minutes.
func (ht *historyTest) stored(id int, broadcast string, offset, length time.Duration) {
	ht.t.Helper()
	ht.exec(`INSERT INTO broadcast_sessions (id, broadcast, started_at, seen_at, ended_at, title, category)
		OVERRIDING SYSTEM VALUE VALUES ($1, $2, $3, $4, $4, 'Night drive', 'Music')`,
		id, broadcast, start.Add(offset), start.Add(offset+length))
}

func (ht *historyTest) minute(session, n, viewers int, chat, follows, clips any) {
	ht.t.Helper()
	ht.exec(`INSERT INTO broadcast_minutes (session_id, minute, viewers, chat_messages, follows, clips)
		VALUES ($1, $2, $3, $4, $5, $6)`, session, start.Add(time.Duration(n)*time.Minute), viewers, chat, follows, clips)
}

type detail struct {
	Stream   Stream   `json:"stream"`
	Previous *Stream  `json:"previous"`
	Minutes  []Minute `json:"minutes"`
}

func TestReadsFinishedBroadcasts(t *testing.T) {
	ht := newHistoryTest(t)
	alice := &auth.User{Name: "Alice", Role: auth.Streamer}

	// Counted, with the chat unread in one minute.
	ht.stored(1, "alice.hang", 0, 2*time.Minute)
	ht.minute(1, 0, 2, 7, 1, 0)
	ht.minute(1, 1, 5, nil, 0, 2)
	// Its second minute is not counted yet.
	ht.stored(2, "alice.hang", time.Hour, 2*time.Minute)
	ht.minute(2, 60, 3, 4, 0, 0)
	ht.minute(2, 61, 4, nil, nil, nil)
	// No minutes at all.
	ht.stored(3, "alice.hang", 2*time.Hour, 0)
	// Another channel's, and one still live.
	ht.stored(4, "bob.hang", 3*time.Hour, time.Minute)
	ht.exec(`INSERT INTO broadcast_sessions (id, broadcast, started_at, seen_at, title, category)
		OVERRIDING SYSTEM VALUE VALUES (5, 'alice.hang', $1, $1, '', '')`, start.Add(4*time.Hour))

	var list struct{ Streams []Stream }
	if code := ht.get(alice, "/api/channel/streams", &list); code != 200 {
		t.Fatal(code)
	}
	s := list.Streams
	if len(s) != 3 || s[0].ID != 3 || s[1].ID != 2 || s[2].ID != 1 {
		t.Fatalf("list: %+v", s)
	}
	if none := s[0]; none.Minutes != 0 || none.Counting || none.AverageViewers != nil ||
		none.PeakViewers != nil || none.ChatMessages != nil || none.Follows != nil || none.Clips != nil {
		t.Fatalf("no data: %+v", none)
	}
	if c := s[1]; !c.Counting || !is(c.PeakViewers, 4) || c.ChatMessages != nil || c.Follows != nil || c.Clips != nil {
		t.Fatalf("counting: %+v", c)
	}
	if a := s[2]; a.Counting || a.Minutes != 2 || a.AverageViewers == nil || *a.AverageViewers != 3.5 ||
		!is(a.PeakViewers, 5) || !is(a.ChatMessages, 7) || !is(a.Follows, 1) || !is(a.Clips, 2) ||
		a.Title != "Night drive" || a.EndedAt.Sub(a.StartedAt) != 2*time.Minute {
		t.Fatalf("counted: %+v", a)
	}

	var got detail
	if code := ht.get(alice, "/api/channel/streams/2", &got); code != 200 {
		t.Fatal(code)
	}
	if got.Stream.ID != 2 || got.Previous == nil || got.Previous.ID != 1 || len(got.Minutes) != 2 ||
		!is(got.Minutes[0].ChatMessages, 4) || got.Minutes[1].Follows != nil || got.Minutes[1].Viewers != 4 {
		t.Fatalf("detail: %+v", got)
	}
	got = detail{}
	if code := ht.get(alice, "/api/channel/streams/1", &got); code != 200 || got.Previous != nil {
		t.Fatal(code, got.Previous)
	}
}

func TestListsARange(t *testing.T) {
	ht := newHistoryTest(t)
	alice := &auth.User{Name: "alice", Role: auth.Streamer}
	ht.stored(1, "alice.hang", 0, time.Minute)
	ht.stored(2, "alice.hang", 24*time.Hour, time.Minute)
	ht.stored(3, "alice.hang", 48*time.Hour, time.Minute)
	at := func(offset time.Duration) string { return start.Add(offset).Format(time.RFC3339) }

	var list struct{ Streams []Stream }
	// From the start of the range, up to but not including its end.
	path := "/api/channel/streams?from=" + at(0) + "&to=" + at(48*time.Hour)
	if code := ht.get(alice, path, &list); code != 200 || len(list.Streams) != 2 ||
		list.Streams[0].ID != 2 || list.Streams[1].ID != 1 {
		t.Fatal(code, list.Streams)
	}
	for _, query := range []string{
		"from=" + at(0),
		"from=yesterday&to=" + at(0),
		"from=" + at(time.Hour) + "&to=" + at(0),
		"from=" + at(0) + "&to=" + at(400*24*time.Hour),
	} {
		if code := ht.get(alice, "/api/channel/streams?"+query, &list); code != 400 {
			t.Errorf("%s: %d", query, code)
		}
	}
}

func TestOnlyTheStreamerReadsHistory(t *testing.T) {
	ht := newHistoryTest(t)
	ht.stored(1, "bob.hang", 0, time.Minute)
	var out detail
	for _, test := range []struct {
		user *auth.User
		path string
		want int
	}{
		{nil, "/api/channel/streams", 401},
		{nil, "/api/channel/streams/1", 401},
		{&auth.User{Name: "alice", Role: auth.Streamer}, "/api/channel/streams?broadcast=bob.hang", 403},
		// Another channel's stream is not among the caller's own.
		{&auth.User{Name: "alice", Role: auth.Streamer}, "/api/channel/streams/1", 404},
		{&auth.User{Name: "bob", Role: auth.Viewer}, "/api/channel/streams/1", 403},
		{&auth.User{Name: "bob", Role: auth.Streamer}, "/api/channel/streams/1", 200},
		{&auth.User{Name: "bob", Role: auth.Streamer}, "/api/channel/streams/x", 404},
		{&auth.User{Name: "root", Role: auth.Admin}, "/api/channel/streams/1?broadcast=bob.hang", 200},
	} {
		if got := ht.get(test.user, test.path, &out); got != test.want {
			t.Errorf("%+v %s: %d, want %d", test.user, test.path, got, test.want)
		}
	}
}
