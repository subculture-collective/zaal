package cliproom

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
)

func TestDeskReview(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	user := func(name string, role auth.Role) *auth.User {
		u := &auth.User{Role: role, Name: name}
		check(db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, role, name+"@example.com").Scan(&u.ID))
		return u
	}
	owner, other, fan := user("Owner", auth.Streamer), user("Other", auth.Admin), user("Fan", auth.Viewer)
	var actor *auth.User
	mux := http.NewServeMux()
	cards := &Cards{entries: map[string]card{}}
	source := Source(db, cards)
	read := func(u *auth.User, status int) string {
		t.Helper()
		res := httptest.NewRecorder()
		source(res, httptest.NewRequest("GET", "/api/channel/cliproom/source", nil), u.ID)
		if res.Code != status || res.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("source for %s: %d %s", u.Role, res.Code, res.Body)
		}
		return strings.TrimSpace(res.Body.String())
	}
	var changes []string
	var actions []chat.Action
	var unavailable bool
	session := func(*http.Request) (*auth.User, error) { return actor, nil }
	Routes(mux, db, session, cards, func(id, kind, value string) {
		if id != owner.ID || kind != "cliproom.changed" || value != "" {
			t.Fatalf("unexpected publication: %s %s %q", id, kind, value)
		}
		// A separate connection must already see the committed selection.
		changes = append(changes, read(owner, 200))
	}, func(ctx context.Context, action chat.Action) error {
		if unavailable {
			return errors.New("audit offline")
		}
		actions = append(actions, action)
		return nil
	})
	request := func(body string, status int) []item {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, httptest.NewRequest(method, "/api/me/cliproom/items", strings.NewReader(body)))
		if res.Code != status {
			t.Fatalf("%s: got %d %s, want %d", body, res.Code, res.Body, status)
		}
		var items []item
		if status == 200 {
			check(json.Unmarshal(res.Body.Bytes(), &items))
			if items == nil {
				t.Fatal("expected an array")
			}
		}
		return items
	}
	act := func(id int64, action string, status int) []item {
		t.Helper()
		return request(fmt.Sprintf(`{"id":%d,"action":%q}`, id, action), status)
	}
	add := func(slug string, approved bool) int64 {
		var id int64
		raw := "https://clips.twitch.tv/" + slug
		check(db.QueryRow(ctx, `INSERT INTO cliproom_items(channel_id,url,kind,submitter,approved) VALUES($1,$2,'twitch',$3,$4) RETURNING id`, owner.ID, raw, fan.ID, approved).Scan(&id))
		cards.entries[raw] = card{Title: slug, Seconds: 24, expires: time.Now().Add(time.Hour)}
		return id
	}
	a, b, c := add("First", false), add("Second", true), add("Third", false)
	_, err := db.Exec(ctx, "INSERT INTO cliproom_votes VALUES($1,$2)", c, other.ID)
	check(err)
	request("", 401)
	actor = fan
	request("", 403)
	act(a, "approve", 403)
	actor = other
	if len(request("", 200)) != 0 {
		t.Fatal("leaked another room")
	}
	for _, action := range []string{"approve", "reject", "up", "down", "play", "skip"} {
		act(b, action, 409)
	}
	actor = owner
	request(`{"action":"play","id":1,"channel":"other"}`, 400)
	act(a, "unknown", 400)
	for _, action := range []string{"up", "down", "play", "skip"} {
		act(a, action, 409)
	}
	act(b, "reject", 409)
	act(b, "play", 200)
	act(a, "play", 409)
	read(fan, 403)
	if read(other, 200) != "null" || len(changes) != 1 || changes[0] != `{"submitter":"Fan","title":"Second"}` {
		t.Fatalf("unexpected source state: %v", changes)
	}
	if current := request("", 200); !current[2].Playing {
		t.Fatal("failed play cleared the current selection")
	}
	items := request("", 200)
	if len(items) != 3 || items[0].Submitter != "Fan" || items[0].Title != "First" || items[0].Seconds != 24 || items[1].Votes != 1 {
		t.Fatal(items)
	}
	unavailable = true
	act(c, "reject", 503)
	act(b, "skip", 503)
	if got := request("", 200); len(got) != 3 || got[1].Votes != 1 || !got[2].Playing {
		t.Fatalf("failed audit changed room: %+v", got)
	}
	unavailable = false
	act(c, "reject", 200)
	act(c, "reject", 409)
	var votes int
	check(db.QueryRow(ctx, "SELECT count(*) FROM cliproom_votes").Scan(&votes))
	if votes != 0 {
		t.Fatal("rejected votes survived")
	}
	act(a, "approve", 200)
	act(a, "up", 409)
	act(b, "down", 409)
	if items = act(a, "down", 200); items[0].ID != b || items[1].ID != a {
		t.Fatal(items)
	}
	if items = request("", 200); items[0].ID != b {
		t.Fatal(items)
	}
	if items = act(a, "up", 200); items[0].ID != a {
		t.Fatal(items)
	}
	act(a, "play", 200)
	if items = act(b, "play", 200); items[0].Playing || !items[1].Playing {
		t.Fatal(items)
	}
	if items = act(b, "skip", 200); len(items) != 1 || items[0].Playing {
		t.Fatal(items)
	}
	act(a, "skip", 200)
	if len(changes) != 5 || changes[1] != `{"submitter":"Fan","title":"First"}` || changes[2] != changes[0] || changes[3] != "null" || changes[4] != "null" {
		t.Fatalf("unexpected committed selections: %v", changes)
	}
	if len(actions) != 3 {
		t.Fatalf("unexpected actions: %+v", actions)
	}
	for i, want := range []struct {
		action string
		id     int64
		slug   string
	}{{"clip_reject", c, "Third"}, {"clip_skip", b, "Second"}, {"clip_skip", a, "First"}} {
		got := actions[i]
		if got.Type != want.action || got.ID != fmt.Sprint(want.id) || got.Note != "https://clips.twitch.tv/"+want.slug ||
			got.UserID != fan.ID || got.User != "Fan" || got.ModeratorID != owner.ID || got.Moderator != "Owner" || got.Channel != "chat:owner.hang" || got.AtMS <= 0 {
			t.Errorf("wrong item or actor: %+v", got)
		}
	}
	mux = http.NewServeMux()
	Routes(mux, db, session, cards, nil, nil)
	act(add("Fourth", false), "reject", 503)
}
