package deck

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func TestQuestions(t *testing.T) {
	ctx, db := t.Context(), submitDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(sql string, args ...any) { t.Helper(); _, err := db.Exec(ctx, sql, args...); check(err) }
	user := func(name string, role auth.Role) *auth.User {
		u := &auth.User{Name: name, Role: role}
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, name+"@example.org", role).Scan(&u.ID))
		return u
	}
	owner, other := user("Host", auth.Streamer), user("Other", auth.Streamer)
	alice, bob := user("Alice", auth.Viewer), user("Bob", auth.Viewer)
	actor := bob
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	var events atomic.Int32
	h.Publish = func(feed, kind, value string) {
		if kind != "deck.changed" || value != "" {
			t.Error("unexpected event")
		}
		events.Add(1)
	}
	submit := func(channel string, u *auth.User, text string) error {
		var notify func()
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			return h.Submit(ctx, tx, intake.Command{Channel: channel, UserID: u.ID, Text: text, AfterCommit: func(f func()) { notify = f }})
		})
		if err == nil && notify != nil {
			notify()
		}
		return err
	}
	count := func(want int) {
		t.Helper()
		var n, links int
		check(db.QueryRow(ctx, "SELECT (SELECT count(*) FROM deck_questions),(SELECT count(*) FROM deck_items)").Scan(&n, &links))
		if n != want || links != 0 {
			t.Fatalf("%d questions, %d links", n, links)
		}
	}
	check(submit("host", alice, "!question off"))
	exec("INSERT INTO deck_settings(channel_id,enabled,followers_only,command) VALUES($1,true,true,'!news'),($2,true,false,'')", owner.ID, other.ID)
	check(submit("host", alice, "!question not following"))
	exec("INSERT INTO follows(follower_id,channel_id) VALUES($1,$2),($3,$2)", alice.ID, owner.ID, bob.ID)
	check(submit("host", alice, "!question   "))
	check(submit("host", alice, "!questions first"))
	count(0)
	var wg sync.WaitGroup
	for i := range 12 {
		wg.Go(func() {
			channel := "host"
			if i%2 == 0 {
				channel = "other"
			}
			if err := submit(channel, alice, "!QUESTION  https://example.invalid/why? "); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	count(1)
	if events.Load() != 2 {
		t.Fatal("rate-limited commands notified")
	}
	exec("UPDATE deck_questions SET submitted_at=now()-interval '20 seconds'")
	check(submit("host", alice, "!question First?"))
	check(submit("host", bob, "!question Second?"))
	count(3)
	if events.Load() != 6 {
		t.Fatal("missing submission event")
	}
	firstID := func(text string) string {
		var id string
		check(db.QueryRow(ctx, "SELECT id FROM deck_questions WHERE body=$1", text).Scan(&id))
		return id
	}
	first, second := firstID("First?"), firstID("Second?")
	exec("INSERT INTO deck_questions(channel_id,submitter_id,body,status,showing) VALUES($1,$2,'Foreign','approved',true)", other.ID, bob.ID)
	foreign := firstID("Foreign")
	mux := http.NewServeMux()
	h.Routes(mux)
	var actions []chat.Action
	audit := func(_ context.Context, a chat.Action) error { actions = append(actions, a); return nil }
	h.Audit = audit
	call := func(method, path, body string, code int) string {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/api/channels/host/"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		mux.ServeHTTP(w, r)
		if w.Code != code || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: got %d %s, want %d", path, body, w.Code, w.Body, code)
		}
		return w.Body.String()
	}
	act := func(id, action string, want int) {
		t.Helper()
		before := events.Load()
		call("PUT", "deck/questions/"+id, `{"action":"`+action+`"}`, want)
		if want == 204 {
			before += 2
			a := actions[len(actions)-1]
			if a.Type != "deck_question_"+action || a.ModeratorID != actor.ID || a.ID != id || a.Channel != "chat:host.hang" || a.Note != "" {
				t.Fatal(a)
			}
		}
		if events.Load() != before {
			t.Fatal("wrong event count")
		}
	}
	source := func(want string) {
		t.Helper()
		w := httptest.NewRecorder()
		h.Source(w, httptest.NewRequest("GET", "/api/channel/deck/source?next=1", nil), owner.ID)
		if got := strings.TrimSpace(w.Body.String()); got != want {
			t.Fatalf("source %s, want %s", got, want)
		}
	}
	source("null")
	actor = nil
	act(first, "approve", 401)
	actor = bob
	act(first, "approve", 403)
	exec("INSERT INTO deck_helpers VALUES($1,$2,false,false,true)", owner.ID, bob.ID)
	if strings.Contains(call("GET", "deck", "", 200), "First?") {
		t.Fatal("curator saw a question")
	}
	act(first, "show", 403)
	exec("UPDATE deck_helpers SET can_triage=true")
	if got := call("GET", "triage", "", 200); !strings.Contains(got, "First?") || !strings.Contains(got, `"can_set_now_playing":false`) {
		t.Fatal("missing pending question")
	}
	act(first, "approve", 204)
	act(first, "approve", 409)
	act(first, "show", 403)
	source("null")
	actor = alice
	exec("INSERT INTO channel_moderators(channel_id,user_id) VALUES($1,$2)", owner.ID, alice.ID)
	act(first, "show", 403)
	exec("UPDATE deck_helpers SET can_triage=false,can_set_now_playing=true")
	actor = bob
	act(second, "approve", 403)
	act(second, "show", 409)
	if got := call("GET", "deck", "", 200); !strings.Contains(got, "First?") || strings.Contains(got, "Second?") || strings.Contains(got, "Foreign") {
		t.Fatal(got)
	}
	act(first, "show", 204)
	act(foreign, "show", 409)
	source(`{"question":"First?"}`)
	actor = alice
	act(first, "answered", 409)
	act(second, "approve", 204)
	actor = owner
	if !strings.Contains(call("GET", "triage", "", 200), `"can_set_now_playing":true`) {
		t.Fatal("owner cannot control overlay from triage")
	}
	h.Audit = func(context.Context, chat.Action) error { return errors.New("offline") }
	act(second, "show", 500)
	source(`{"question":"First?"}`)
	h.Audit = audit
	act(second, "show", 204)
	act(first, "hide", 409)
	source(`{"question":"Second?"}`)
	act(second, "hide", 204)
	source("null")
	act(second, "show", 204)
	act(second, "answered", 204)
	act(second, "show", 409)
	source("null")
	act(first, "show", 204)
	exec("DELETE FROM users WHERE id=$1", alice.ID)
	source("null")
	var forgotten int
	check(db.QueryRow(ctx, "SELECT count(*) FROM deck_questions WHERE submitter_id IS NULL AND body='deleted user' AND NOT showing").Scan(&forgotten))
	if forgotten != 2 {
		t.Fatal("missing anonymized rows")
	}
	exec("DELETE FROM users WHERE id IN ($1,$2)", owner.ID, other.ID)
	count(0)
}
