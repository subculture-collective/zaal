package points

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
)

func TestModeration(t *testing.T) {
	ctx, db := t.Context(), testDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	user := func(name string, role auth.Role) *auth.User {
		u := &auth.User{Name: name, Role: role}
		check(db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, role, name+"@example.com").Scan(&u.ID))
		return u
	}
	owner, other := user("Owner", auth.Streamer), user("Other", auth.Streamer)
	mod, viewer := user("Helper", auth.Viewer), user("Viewer", auth.Viewer)
	admin := user("Boss", auth.Admin)
	var actions []chat.Action
	var offline bool
	var actor *auth.User
	h := Moderation{DB: db, User: func(*http.Request) (*auth.User, error) { return actor, nil }, Audit: func(_ context.Context, a chat.Action) error {
		if offline {
			return errors.New("offline")
		}
		actions = append(actions, a)
		return nil
	}}
	mux := http.NewServeMux()
	h.Routes(mux)
	call := func(by *auth.User, channel, body string, want int) {
		t.Helper()
		actor = by
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/channels/"+channel+"/points/manage", strings.NewReader(body)))
		if w.Code != want {
			t.Fatalf("%s %s: got %d %s, want %d", channel, body, w.Code, w.Body, want)
		}
	}
	balance := func(channel, u *auth.User, want int64) {
		t.Helper()
		got, err := Balance(ctx, db, channel.ID, u.ID)
		check(err)
		if got != want {
			t.Fatalf("%s in %s: got %d, want %d", u.Name, channel.Name, got, want)
		}
	}
	const grant = `{"action":"grant","viewer":"viewer","amount":80}`
	const remove = `{"action":"remove","viewer":"Viewer","amount":50}`
	const reset = `{"action":"reset","confirm":"owner"}`
	call(nil, "owner", grant, 401)
	call(mod, "owner", grant, 403)
	_, err := db.Exec(ctx, "INSERT INTO channel_moderators VALUES($1,$2)", owner.ID, mod.ID)
	check(err)
	call(mod, "other", grant, 403)
	call(mod, "owner", `{"action":"grant","viewer":"Viewer","amount":-1}`, 400)
	call(mod, "owner", `{"action":"remove","viewer":"Viewer","amount":0}`, 400)
	call(mod, "owner", `{"action":"grant","viewer":"Missing","amount":5}`, 404)
	offline = true
	call(mod, "owner", grant, 503)
	balance(owner, viewer, 0)
	offline = false
	call(mod, "owner", grant, 204)
	call(mod, "owner", remove, 204)
	call(mod, "owner", remove, 409)
	balance(owner, viewer, 30)
	if len(actions) != 2 || actions[0].Type != "points_grant" || actions[0].Affected != 80 || actions[1].Type != "points_remove" || actions[1].Affected != 50 {
		t.Fatal(actions)
	}
	for _, a := range actions {
		if a.Channel != "chat:owner.hang" || a.ModeratorID != mod.ID || a.Moderator != mod.Name || a.UserID != viewer.ID || a.User != viewer.Name || a.AtMS == 0 {
			t.Fatal(a)
		}
	}
	call(admin, "other", grant, 204)
	call(owner, "owner", `{"action":"grant","viewer":"Helper","amount":10}`, 204)
	call(mod, "owner", reset, 403)
	call(admin, "owner", reset, 403)
	call(owner, "owner", `{"action":"reset"}`, 400)
	call(owner, "owner", `{"action":"reset","confirm":"other"}`, 400)
	offline = true
	call(owner, "owner", reset, 503)
	offline = false
	balance(owner, viewer, 30)
	balance(owner, mod, 10)
	call(owner, "owner", reset, 204)
	balance(owner, viewer, 0)
	balance(owner, mod, 0)
	balance(other, viewer, 80)
	if len(actions) != 5 || actions[4].Type != "points_reset" || actions[4].Users != 2 || actions[4].ModeratorID != owner.ID || actions[4].UserID != "" {
		t.Fatal(actions)
	}
	var entries int
	check(db.QueryRow(ctx, "SELECT count(*) FROM point_ledger WHERE channel_id=$1", owner.ID).Scan(&entries))
	if entries != 5 {
		t.Fatalf("got %d ledger entries, want 5", entries)
	}

	// A reset must include a spend that is still waiting to commit. A stale
	// snapshot would subtract 80 here, leaving the viewer with -50.
	call(mod, "owner", grant, 204)
	tx, err := db.Begin(ctx)
	check(err)
	defer tx.Rollback(ctx)
	check(Apply(ctx, tx, owner.ID, viewer.ID, "vote", "poll", -50))
	done := make(chan error, 1)
	go func() { done <- h.apply(ctx, owner.ID, "owner", owner, adjustment{Action: "reset", Confirm: "owner"}) }()
	for deadline := time.Now().Add(3 * time.Second); ; {
		var waiting bool
		check(db.QueryRow(ctx, `SELECT EXISTS(SELECT FROM pg_locks WHERE locktype='advisory' AND NOT granted AND $1=ANY(pg_blocking_pids(pid)))`, int32(tx.Conn().PgConn().PID())).Scan(&waiting))
		if waiting {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("reset skipped pending spend: %v", err)
		case <-time.After(10 * time.Millisecond):
		}
		if time.Now().After(deadline) {
			t.Fatal("reset never waited for pending spend")
		}
	}
	check(tx.Commit(ctx))
	check(<-done)
	balance(owner, viewer, 0)
	balance(other, viewer, 80)
}
