package safety

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/report"
)

var fixture = pgtest.NewTemplate(auth.Migrate, report.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { fixture.Run(m) }

func TestWatchLog(t *testing.T) {
	db := fixture.Pool(t)
	ctx := t.Context()
	ids := map[string]string{}
	for name, role := range map[string]string{"alice": "streamer", "bob": "viewer", "mod": "viewer", "staff": "moderator", "other": "streamer"} {
		var id string
		if err := db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$1||'@example.org','x') RETURNING id", name, role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids[name] = id
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO channel_moderators VALUES($1,$2)", ids["alice"], ids["mod"])
	mux := http.NewServeMux()
	Routes(mux, db, func(r *http.Request) (*auth.User, error) {
		id := ids[r.Header.Get("Actor")]
		if id == "" {
			return nil, nil
		}
		return &auth.User{ID: id}, nil
	})
	call := func(name, channel, body string, want int) page {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "PUT"
		}
		req := httptest.NewRequest(method, "/api/channels/"+channel+"/watch", strings.NewReader(body))
		req.Header.Set("Actor", name)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s got %d want %d: %s", name, body, w.Code, want, w.Body.String())
		}
		var p page
		if want == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
				t.Fatal(err)
			}
		}
		return p
	}
	call("", "alice", "", 401)
	call("bob", "alice", "", 403)
	call("mod", "other", "", 403)
	call("bob", "alice", `{"watch":"mod"}`, 403)
	call("alice", "alice", `{"conditions":["anything"]}`, 400)
	call("mod", "alice", `{"watch":"Bob"}`, 200)
	exec(`INSERT INTO reports(reporter_id,target_type,target_id,reason,chat)
 VALUES($1,'chat_user','alice.hang/'||$2,'spam',jsonb_build_object('channel','alice.hang','user_id',$2::text))`, ids["mod"], ids["bob"])
	now := time.Now().UnixMilli()
	e := event{ID: "one", UserID: ids["bob"], Channel: "alice", AtMS: now, Text: "hello", Held: true}
	send := func(e event) {
		t.Helper()
		if err := record(ctx, db, e); err != nil {
			t.Fatal(err)
		}
	}
	send(e)
	send(e)
	p := call("staff", "alice", "", 200)
	if len(p.Messages) != 1 || !slices.Equal(p.Messages[0].Matched, conditions) {
		t.Fatal(p)
	}
	e.ID = "two"
	e.AtMS++
	e.Held = false
	send(e)
	p = call("mod", "alice", "", 200)
	if !slices.Equal(p.Messages[0].Matched, []string{"watching", "new", "reported"}) {
		t.Fatal(p)
	}
	send(event{ID: "one", UserID: ids["bob"], Channel: "alice", AtMS: now + 2, Action: "approve", Moderator: "mod"})
	send(event{UserID: ids["bob"], Channel: "alice", AtMS: now + 3, Action: "ban", Moderator: "mod"})
	p = call("alice", "alice", `{"conditions":[]}`, 200)
	if !strings.Contains(string(p.Messages[0].Actions), "ban") || !strings.Contains(string(p.Messages[1].Actions), "approve") {
		t.Fatal(p)
	}
	e.ID = "three"
	e.Held = true
	send(e)
	if len(call("alice", "alice", "", 200).Messages) != 2 {
		t.Fatal("disabled conditions still recorded")
	}
	call("alice", "alice", `{"remove":"bob"}`, 200)
	call("alice", "alice", `{"conditions":["watching","new","first","reported"]}`, 200)
	exec("UPDATE reports SET status='closed'")
	exec("UPDATE users SET created_at=now()-interval '25 hours' WHERE id=$1", ids["bob"])
	e.ID = "four"
	send(e)
	if len(call("alice", "alice", "", 200).Messages) != 2 {
		t.Fatal("old returning account still matched")
	}
	e.Channel = "other"
	e.ID = "other"
	e.Held = false
	send(e)
	if p = call("other", "other", "", 200); len(p.Messages) != 1 || !slices.Equal(p.Messages[0].Matched, []string{"first"}) {
		t.Fatal(p)
	}
	exec("DELETE FROM channel_moderators")
	call("mod", "alice", "", 403)
	exec("UPDATE safety_messages SET sent_at=now()-interval '31 days', flag_id=CASE WHEN id='one' THEN 1 END WHERE channel_id=$1", ids["alice"])
	if err := Prune(ctx, db); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM safety_messages WHERE id IN ('one','other')").Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	if err := db.QueryRow(ctx, "SELECT count(*) FROM safety_actions").Scan(&count); err != nil || count != 1 {
		t.Fatal(count, err)
	}
	if err := db.QueryRow(ctx, "SELECT count(*) FROM safety_messages WHERE id='two'").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}
