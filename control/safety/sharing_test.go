package safety

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/subculture-collective/zaal/control/auth"
)

func TestPrivateWarnings(t *testing.T) {
	ctx := t.Context()
	db := fixture.Pool(t)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}
	users := map[string]*auth.User{}
	for name, role := range map[string]auth.Role{"src": "streamer", "peer": "streamer", "late": "streamer", "other": "streamer", "direct": "streamer", "helper": "viewer", "fan": "viewer", "boss": "admin", "staff": "moderator"} {
		u := &auth.User{Name: name, Role: role}
		if err := db.QueryRow(ctx, `INSERT INTO users(name,email,role,password_hash) VALUES($1,$1||'@example.org',$2,'x') RETURNING id`, name, role).Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		users[name] = u
	}
	id := func(name string) string { return users[name].ID }
	exec("INSERT INTO channel_moderators VALUES($1,$2)", id("peer"), id("helper"))
	exec(`INSERT INTO safety_messages(id,channel_id,user_id,sent_at,body,matched) VALUES
 ('a',$1,$2,now(),'chosen text','{new}'),('b',$1,$2,now(),'unselected','{held}'),('c',$1,$2,now(),'unrelated','{held}')`, id("src"), id("fan"))
	exec("INSERT INTO safety_actions VALUES('a',now(),'secretMod','approve')")
	group := func(owner, partner string) uuid.UUID {
		g := uuid.New()
		if partner != "" {
			exec("INSERT INTO safety_groups(id,owner_id,partner_id) VALUES($1,$2,$3)", g, id(owner), id(partner))
		} else {
			exec("INSERT INTO safety_groups(id,owner_id,name) VALUES($1,$2,'roster')", g, id(owner))
		}
		return g
	}
	member := func(g uuid.UUID, channel string) uuid.UUID {
		m := uuid.New()
		exec("INSERT INTO safety_memberships(id,group_id,channel_id,joined_at) VALUES($1,$2,$3,now())", m, g, id(channel))
		return m
	}
	g := group("other", "")
	member(g, "other")
	source, peer, late := member(g, "src"), member(g, "peer"), member(g, "late")
	exec("UPDATE safety_memberships SET joined_at=NULL WHERE id=$1", late)
	second := group("peer", "")
	member(second, "peer")
	outsider := member(second, "other")
	pair := group("src", "direct")
	a, b := member(pair, "src"), member(pair, "direct")
	mux := http.NewServeMux()
	Routes(mux, db, func(r *http.Request) (*auth.User, error) { return users[r.Header.Get("Actor")], nil })
	mux.Handle("POST /internal/safety", Internal(db))
	call := func(actor, path string, body any, want int) string {
		t.Helper()
		method := "GET"
		if body != nil {
			method = "POST"
		}
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Actor", actor)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != want || (strings.HasPrefix(path, "/api") && w.Header().Get("Cache-Control") != "no-store") {
			t.Fatalf("%s %s got %d want %d", actor, path, w.Code, want)
		}
		return w.Body.String()
	}
	path := func(room string) string { return "/api/channels/" + room + "/watch" }
	read := func(room string, count int) uuid.UUID {
		t.Helper()
		raw := call(room, path(room)+"/warnings", nil, 200)
		var data []struct{ ID uuid.UUID }
		if json.Unmarshal([]byte(raw), &data) != nil || len(data) != count {
			t.Fatalf("%s wanted %d warnings, got %s", room, count, raw)
		}
		for _, v := range []string{"private", "secretMod", "unselected", "unrelated", "roster", "approve", "author", "moderator", "context", "matched", "address", "reputation", "score", id("src"), id("fan"), id("staff"), source.String(), peer.String()} {
			if strings.Contains(raw, v) {
				t.Fatalf("leaked %s", v)
			}
		}
		if count == 0 {
			return uuid.Nil
		}
		for _, v := range []string{"chosen text", "spam", "src", "fan", "shared explanation"} {
			if !strings.Contains(raw, v) {
				t.Fatalf("missing %s", v)
			}
		}
		return data[0].ID
	}
	join := func(room string) {
		t.Helper()
		call("", "/internal/safety", event{Channel: room, UserID: id("fan"), Action: "arrival", AtMS: time.Now().Add(time.Second).UnixMilli()}, 204)
	}
	flag := change{Action: "flag", Category: "spam", Context: "private", Messages: []string{"a", "b"}}
	call("staff", path("src"), flag, 204)
	join("peer")
	read("peer", 0)
	c := change{Action: "publish", ID: 1, Explanation: "shared explanation", Messages: []string{"a"}, Audiences: []audience{{source, []uuid.UUID{peer}}, {a, []uuid.UUID{b}}}}
	for _, wrong := range []uuid.UUID{late, outsider, source, b} {
		bad := c
		bad.Audiences = []audience{{source, []uuid.UUID{wrong}}}
		call("src", path("src"), bad, 400)
	}
	bad := c
	bad.Messages = []string{"c"}
	call("src", path("src"), bad, 400)
	call("peer", path("peer"), c, 400)
	call("src", path("src"), c, 204)
	read("peer", 0)
	exec("UPDATE safety_memberships SET joined_at=now() WHERE id=$1", late)
	call("src", path("src"), change{Action: "renew", ID: 1}, 204)
	for _, room := range []string{"other", "late", "peer"} {
		join(room)
	}
	read("other", 0)
	read("late", 0)
	delivery := read("peer", 1)
	// A client can post without requesting history. Only the first post
	// after sharing may fill a missing arrival, even with logging disabled.
	exec("INSERT INTO safety_settings(channel_id,conditions) VALUES ($1,'{}')", id("direct"))
	post := func(key string, at int64) {
		call("", "/internal/safety", event{Channel: "direct", UserID: id("fan"), ID: key, Text: "hello", AtMS: at}, 204)
	}
	first := time.Now().Add(time.Second).UnixMilli()
	post("before", first-60000)
	read("direct", 0)
	post("first", first)
	direct := read("direct", 1)
	post("next", first+1000)
	var arrived time.Time
	if err := db.QueryRow(ctx, "SELECT arrived_at FROM safety_deliveries WHERE id=$1", direct).Scan(&arrived); err != nil || arrived.UnixMilli() != first {
		t.Fatalf("first post time = %v, want %d ms, error %v", arrived, first, err)
	}
	call("helper", path("peer"), change{Action: "watching", Share: delivery}, 204)
	call("peer", path("peer"), change{Action: "banned", Share: delivery}, 400)
	call("peer", path("peer"), change{Action: "dismissed", Share: direct}, 400)
	call("direct", path("direct"), change{Action: "dismissed", Share: direct}, 204)
	if !strings.Contains(call("helper", path("peer")+"/warnings", nil, 200), "watching") || !strings.Contains(call("direct", path("direct")+"/warnings", nil, 200), "dismissed") {
		t.Fatal("decisions crossed channels")
	}
	check := event{Action: "check-ban", Warning: delivery, Channel: "peer", Actor: id("helper"), AtMS: 1}
	if !strings.Contains(call("", "/internal/safety", check, 200), id("fan")) {
		t.Fatal("wrong ban target")
	}
	exec("DELETE FROM channel_moderators")
	call("", "/internal/safety", check, 403)
	call("helper", path("peer")+"/warnings", nil, 403)
	call("helper", path("peer"), change{Action: "watching", Share: delivery}, 403)
	check.Actor = id("peer")
	check.UserID = id("fan")
	check.Action = "confirm-ban"
	call("", "/internal/safety", check, 204)
	if !strings.Contains(call("peer", path("peer")+"/warnings", nil, 200), "banned") {
		t.Fatal("missing ban review")
	}
	end := func(m uuid.UUID) { exec("UPDATE safety_memberships SET ended_at=now(),reason='left' WHERE id=$1", m) }
	end(peer)
	peer = member(g, "peer")
	join("peer")
	read("peer", 0)
	read("direct", 1)
	call("peer", path("peer"), change{Action: "watching", Share: delivery}, 400)
	c.Audiences = []audience{{source, []uuid.UUID{peer}}}
	var pub uuid.UUID
	if err := db.QueryRow(ctx, "SELECT id FROM safety_publications WHERE source_id=$1", source).Scan(&pub); err != nil {
		t.Fatal(err)
	}
	call("src", path("src"), change{Action: "unshare", Share: pub}, 204)
	call("src", path("src"), c, 204)
	join("peer")
	read("peer", 1)
	end(source)
	source = member(g, "src")
	join("peer")
	read("peer", 0)
	call("direct", path("direct"), change{Action: "report", Share: direct, Explanation: "misleading"}, 204)
	const reports = "/api/safety/misuse"
	call("staff", reports, nil, 403)
	if !strings.Contains(call("boss", reports, nil, 200), "misleading") {
		t.Fatal("missing report")
	}
	remove := change{ID: 1}
	call("boss", reports, remove, 400)
	remove.Explanation = "wrong incident"
	call("staff", reports, remove, 403)
	call("boss", reports, remove, 204)
	read("direct", 0)
	if !strings.Contains(call("src", path("src"), nil, 200), "wrong incident") {
		t.Fatal("reason missing")
	}
	c.Audiences = []audience{{a, []uuid.UUID{b}}}
	for i, action := range []string{"unshare", "withdraw", "expire", "delete"} {
		call("src", path("src"), flag, 204)
		c.ID = int64(i + 2)
		call("src", path("src"), c, 204)
		join("direct")
		read("direct", 1)
		switch action {
		case "unshare":
			if err := db.QueryRow(ctx, "SELECT id FROM safety_publications WHERE flag_id=$1", c.ID).Scan(&pub); err != nil {
				t.Fatal(err)
			}
			call("src", path("src"), change{Action: action, Share: pub}, 204)
		case "withdraw":
			call("src", path("src"), change{Action: action, ID: c.ID}, 204)
		case "expire":
			exec("UPDATE chatter_flags SET expires_at=now() WHERE id=$1", c.ID)
		case "delete":
			exec("DELETE FROM users WHERE id=$1", id("fan"))
		}
		join("direct")
		read("direct", 0)
	}
}
