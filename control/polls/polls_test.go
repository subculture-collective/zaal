package polls

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/points"
)

var testDB = pgtest.NewTemplate(auth.Migrate, points.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { testDB.Run(m) }

func TestPoll(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(query string, args ...any) { t.Helper(); _, err := db.Exec(ctx, query, args...); check(err) }
	user := func(name, role string) *auth.User {
		u := &auth.User{Name: name}
		check(db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, role, name+"@example.com").Scan(&u.ID))
		return u
	}
	owner, mod, viewer := user("Owner", "streamer"), user("Helper", "viewer"), user("Viewer", "viewer")
	actor := mod
	mux := http.NewServeMux()
	audits := 0
	Handler{DB: db, User: func(*http.Request) (*auth.User, error) { return actor, nil }, Audit: func(_ context.Context, a chat.Action) error {
		if a.Channel != "chat:owner.hang" || a.Type != "poll" || a.ModeratorID != actor.ID || a.Moderator != actor.Name || a.Note != "Which?" {
			t.Fatal("bad audit")
		}
		audits++
		return nil
	}}.Routes(mux)
	call := func(method, path, body string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/polls/"+path, strings.NewReader(body)))
		if w.Code != want {
			t.Fatalf("got %d %s want %d", w.Code, w.Body, want)
		}
		return w.Body.String()
	}
	const body = `{"question":"Which?","choices":["One","Two"],"seconds":60,"cost":10}`
	call("GET", "owner/manage", "", 403)
	call("POST", "owner", body, 403)
	exec("INSERT INTO channel_moderators VALUES($1,$2)", owner.ID, mod.ID)
	for _, bad := range []string{`["One"]`, `["One"," one "]`, `["","Two"]`, `["1","2","3","4","5","6"]`} {
		call("POST", "owner", strings.Replace(body, `["One","Two"]`, bad, 1), 400)
	}
	call("GET", "owner/manage", "", 204)
	call("POST", "owner", body, 204)
	call("POST", "owner", body, 409)
	if audits != 1 {
		t.Fatal(audits)
	}
	actor = nil
	call("POST", "owner/votes", "{}", 401)
	read := func() result {
		var p result
		check(json.Unmarshal([]byte(call("GET", owner.ID, "", 200)), &p))
		return p
	}
	id := uuid.MustParse(read().ID)
	actor = viewer
	choice := 1
	v := vote{id, uuid.New(), &choice, true}
	if err := cast(ctx, db, owner.ID, viewer.ID, v); err != errExtra {
		t.Fatal(err)
	}
	results := make(chan error, 2)
	for range 2 {
		go func() { results <- cast(ctx, db, owner.ID, viewer.ID, vote{id, uuid.New(), &choice, false}) }()
	}
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	if a != nil || b != errFree {
		t.Fatalf("free votes: %v %v", a, b)
	}
	if err := cast(ctx, db, owner.ID, viewer.ID, v); err != points.ErrInsufficient {
		t.Fatal(err)
	}
	check(pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return points.Apply(ctx, tx, owner.ID, viewer.ID, "seed", "test", 20) }))
	data, _ := json.Marshal(v)
	for range 2 {
		call("POST", "owner/votes", string(data), 204)
	}
	if p := read(); fmt.Sprint(p.Votes) != "[0 2]" || !p.Voted {
		t.Fatal(p)
	}
	balance := func(want int64) {
		got, err := points.Balance(ctx, db, owner.ID, viewer.ID)
		check(err)
		if got != want {
			t.Fatalf("balance %d want %d", got, want)
		}
	}
	balance(10)
	// Block the spend, then close voting before releasing the ledger lock.
	tx, err := db.Begin(ctx)
	check(err)
	defer tx.Rollback(ctx)
	check(points.Apply(ctx, tx, owner.ID, viewer.ID, "lock", "test", -1))
	v.Request = uuid.New()
	go func() { results <- cast(ctx, db, owner.ID, viewer.ID, v) }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		var waiting bool
		check(db.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database()))`).Scan(&waiting))
		if waiting {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("vote never waited on spend")
		}
		time.Sleep(10 * time.Millisecond)
	}
	exec("UPDATE channel_polls SET ends_at=now()-interval '1 second'")
	check(tx.Rollback(ctx))
	if err := <-results; err != errClosed {
		t.Fatal(err)
	}
	balance(10)
	if p := read(); p.Votes[1] != 2 {
		t.Fatal(p)
	}
	actor = owner
	call("POST", "owner", strings.Replace(body, `"cost":10`, `"cost":0`, 1), 204)
	v.Poll = uuid.MustParse(read().ID)
	v.Extra = false
	check(cast(ctx, db, owner.ID, viewer.ID, v))
	v.Extra = true
	v.Request = uuid.New()
	if err := cast(ctx, db, owner.ID, viewer.ID, v); err != errExtra {
		t.Fatal(err)
	}
	balance(10)
}
