package vod

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
)

func TestMarkers(t *testing.T) {
	ct := newClipTest(t)
	ct.ownerOf(t)
	ct.h.WithStats(ct.pool)
	ctx := t.Context()
	users := map[string]*auth.User{"alice": {ID: ct.owner, Name: "Alice"}}
	for _, name := range []string{"mod", "viewer"} {
		u := &auth.User{Name: name}
		if err := ct.pool.QueryRow(ctx, `INSERT INTO users (email, name, password_hash, role)
 VALUES ($1, $2, 'x', 'viewer') RETURNING id`, name+"@example.com", name).Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		users[name] = u
	}
	if _, err := ct.pool.Exec(ctx, "INSERT INTO channel_moderators VALUES ($1,$2)", ct.owner, users["mod"].ID); err != nil {
		t.Fatal(err)
	}

	live := true
	since := time.Now().Add(-time.Hour)
	mux := http.NewServeMux()
	Markers{
		DB:   ct.pool,
		User: func(r *http.Request) (*auth.User, error) { return users[r.Header.Get("X-User")], nil },
		Since: func(_ context.Context, broadcast string) (time.Time, bool, error) {
			return since, live && broadcast == "alice.hang", nil
		},
	}.Routes(mux)
	do := func(who, method, path, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("X-User", who)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s by %q: %d %s", method, path, who, w.Code, w.Body)
		}
		return w.Body.String()
	}
	const path = "/api/channel/markers"
	add := func(who, body string, want int) { t.Helper(); do(who, "POST", path, body, want) }

	add("", `{}`, 401)
	add("viewer", `{"channel":"alice"}`, 403)
	do("viewer", "GET", path+"?channel=alice", "", 403)
	// A viewer has no channel of their own to mark.
	add("viewer", `{}`, 404)
	add("alice", `{"description":"`+strings.Repeat("é", 141)+`"}`, 400)
	add("alice", `{"description":"two\nlines"}`, 400)
	add("alice", `{"description":"  `+strings.Repeat("é", 140)+`  "}`, 201)
	add("mod", `{"channel":"Alice","description":"Boss fight"}`, 201)
	add("alice", `{}`, 201)

	var got struct {
		Live    bool
		Markers []marker
	}
	list := func() {
		t.Helper()
		if err := json.Unmarshal([]byte(do("mod", "GET", path+"?channel=alice", "", 200)), &got); err != nil {
			t.Fatal(err)
		}
	}
	list()
	if !got.Live || len(got.Markers) != 3 || got.Markers[1].Description != "Boss fight" || got.Markers[2].Description != "Marker" {
		t.Fatalf("list: %+v", got)
	}

	// Markers become chapters once the recording holds their moment.
	at := got.Markers[1].At
	if _, err := ct.pool.Exec(ctx, "UPDATE vod_chapters SET played_at=$1 WHERE title='Boss fight'", clipStart.Add(1500*time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	ct.now = clipStart.Add(7 * time.Second)
	clipRecording(ct.m, 1, 1, true, ct.now)
	if err := ct.h.resolveChapters(ctx); err != nil {
		t.Fatal(err)
	}
	chapters, err := ct.h.Chapters(ctx, "alice.hang", []string{rec})
	if err != nil || len(chapters[rec]) != 1 || chapters[rec][0].Title != "Boss fight" || chapters[rec][0].OffsetMS != 1500 {
		t.Fatalf("chapters: %+v %v", chapters, err)
	}

	// The next stream starts with an empty list.
	since = at.Add(time.Hour)
	list()
	if len(got.Markers) != 0 {
		t.Fatalf("earlier stream's markers: %+v", got)
	}
	live = false
	add("alice", `{}`, 409)
	list()
	if got.Live {
		t.Fatal("offline stream listed as live")
	}
}
