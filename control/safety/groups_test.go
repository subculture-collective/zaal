package safety

import (
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

type roster struct {
	ID, Name, Owner, Role, From string
	Members                     []struct{ ID, Name, Role string }
}

func TestMembership(t *testing.T) {
	ctx := t.Context()
	db := fixture.Pool(t)
	service, err := auth.New(db, auth.Config{PublicURL: "https://example.org", Mailer: &auth.DirMailer{Dir: t.TempDir()}})
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	Routes(mux, db, service.SessionUser)
	mux.Handle("/", service.Handler())
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	ids := map[string]string{}
	for name, role := range map[string]string{"owner": "streamer", "delegate": "streamer", "peer": "streamer", "other": "streamer", "staff": "admin", "mod": "moderator"} {
		var id string
		if err := db.QueryRow(ctx, `INSERT INTO users(name,email,role,password_hash,email_verified_at) VALUES($1,$1||'@example.org',$2,'x',now()) RETURNING id`, name, role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids[name] = id
		hash := sha256.Sum256([]byte(name))
		exec("INSERT INTO sessions(token_hash,user_id,expires_at,device) VALUES($1,$2,now()+interval '1 hour','test')", hash[:], id)
	}
	exec("INSERT INTO channel_moderators VALUES($1,$2)", ids["peer"], ids["mod"])
	request := func(actor, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: actor})
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		return w
	}
	const path = "/api/safety/groups"
	call := func(actor, body string, want int) []roster {
		t.Helper()
		method := "POST"
		if body == "" {
			method = "GET"
		}
		w := request(actor, method, path, body)
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s got %d want %d: %s", actor, body, w.Code, want, w.Body)
		}
		if want != 200 {
			return nil
		}
		for _, private := range []string{"@example", "evidence", "flags", "context", ids["owner"], ids["peer"]} {
			if strings.Contains(w.Body.String(), private) {
				t.Fatalf("private field %s", private)
			}
		}
		var result []roster
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	list := func(actor string) []roster { return call(actor, "", 200) }
	one := func(actor string) roster {
		t.Helper()
		r := list(actor)
		if len(r) != 1 {
			t.Fatalf("%s: wanted one group got %+v", actor, r)
		}
		return r[0]
	}
	empty := func(actor string) {
		t.Helper()
		if r := list(actor); len(r) != 0 {
			t.Fatalf("%s has access: %+v", actor, r)
		}
	}
	check := func(query string, args ...any) {
		t.Helper()
		var ok bool
		if err := db.QueryRow(ctx, query, args...).Scan(&ok); err != nil || !ok {
			t.Fatalf("check %s: %v", query, err)
		}
	}
	action := func(verb, id string) string { return `{"action":"` + verb + `","membership":"` + id + `"}` }
	target := func(verb, id, peer string) string {
		return `{"action":"` + verb + `","membership":"` + id + `","target":"` + peer + `"}`
	}
	invite := func(id, name string) string {
		return `{"action":"invite","membership":"` + id + `","name":"` + name + `"}`
	}
	role := func(name string, r auth.Role) {
		t.Helper()
		if err := auth.SetRole(ctx, db, name+"@example.org", r); err != nil {
			t.Fatal(err)
		}
	}
	call("", "", 401)
	call("mod", "", 403)
	call("mod", `{"action":"create","name":"vip"}`, 403)
	call("owner", `{"action":"create","name":" "}`, 400)
	call("owner", `{"action":"direct","name":"peer\u0000"}`, 400)
	call("owner", `{"action":"create","name":"club"}`, 200)
	owner := one("owner").ID
	call("owner", invite(owner, "mod"), 400)
	call("owner", invite(owner, "delegate"), 200)
	delegate := one("delegate").ID
	call("delegate", action("accept", delegate), 200)
	call("owner", target("grant", owner, delegate), 200)
	if one("delegate").Role != "admin" {
		t.Fatal("missing grant")
	}
	call("delegate", invite(delegate, "peer"), 200)
	pending := one("peer")
	if pending.From != "delegate" || pending.Owner != "owner" || pending.Role != "invited" || len(pending.Members) != 0 {
		t.Fatalf("bad disclosure: %+v", pending)
	}
	empty("other")
	empty("staff")
	for _, actor := range []string{"staff", "delegate", "other", "owner"} {
		call(actor, action("accept", pending.ID), 400)
	}
	call("mod", action("accept", pending.ID), 403)
	call("peer", invite(pending.ID, "other"), 400)
	call("peer", action("decline", pending.ID), 200)
	call("peer", action("accept", pending.ID), 400)
	call("delegate", invite(delegate, "peer"), 200)
	expired := one("peer").ID
	exec("UPDATE safety_memberships SET expires_at=now() WHERE id=$1", expired)
	empty("peer")
	call("peer", action("accept", expired), 400)
	call("delegate", invite(delegate, "peer"), 200)
	revoked := one("peer").ID
	call("owner", target("demote", owner, delegate), 200)
	call("peer", action("accept", revoked), 400)
	call("delegate", invite(delegate, "peer"), 400)
	check("SELECT count(*)=2 FROM safety_admin_changes WHERE membership_id=$1", delegate)
	call("owner", target("grant", owner, delegate), 200)
	call("delegate", invite(delegate, "peer"), 200)
	peer := one("peer").ID
	call("peer", action("accept", peer), 200)
	call("peer", action("accept", peer), 400)
	call("delegate", target("grant", delegate, peer), 400)
	call("delegate", target("remove", delegate, owner), 400)
	call("peer", target("remove", peer, delegate), 400)
	if len(one("peer").Members) != 3 {
		t.Fatal("missing roster")
	}
	call("delegate", target("remove", delegate, peer), 200)
	empty("peer")
	call("owner", invite(owner, "peer"), 200)
	rejoin := one("peer").ID
	call("peer", action("accept", rejoin), 200)
	call("owner", target("revoke", owner, peer), 400)
	check("SELECT count(*)=1 AND bool_and(id=$1) FROM safety_current_members WHERE channel_id=$2", rejoin, ids["peer"])
	check("SELECT joined_at IS NOT NULL AND ended_at IS NOT NULL AND ended_by=$2 FROM safety_memberships WHERE id=$1", peer, ids["delegate"])

	// A second group overlaps through peer only.
	call("peer", `{"action":"create","name":"separate"}`, 200)
	second := list("peer")[1].ID
	call("peer", invite(second, "other"), 200)
	other := one("other").ID
	call("other", action("accept", other), 200)
	if len(one("other").Members) != 2 || len(one("owner").Members) != 3 {
		t.Fatal("transitive membership")
	}
	call("owner", target("remove", owner, other), 400)
	call("peer", action("leave", rejoin), 200)
	if one("peer").ID != second {
		t.Fatal("wrong group ended")
	}
	call("peer", action("leave", second), 200)
	empty("other")

	// Use the admin API with the original cookies. A re-grant cannot
	// restore either an accepted membership or an outstanding invitation.
	call("delegate", invite(delegate, "peer"), 200)
	for _, r := range []string{"viewer", "streamer"} {
		w := request("staff", "PUT", "/api/admin/users/"+ids["delegate"]+"/role", `{"role":"`+r+`"}`)
		if w.Code != 200 {
			t.Fatalf("role: %d", w.Code)
		}
		if r == "viewer" {
			call("delegate", "", 403)
		}
	}
	empty("delegate")
	empty("peer")
	call("delegate", invite(delegate, "peer"), 400)
	call("owner", invite(owner, "delegate"), 200)
	delegate = one("delegate").ID
	call("delegate", action("accept", delegate), 200)
	call("owner", target("grant", owner, delegate), 200)
	call("delegate", invite(delegate, "peer"), 200)
	role("owner", auth.Viewer)
	call("owner", "", 403)
	role("owner", auth.Streamer)
	empty("owner")
	empty("delegate")
	empty("peer")
	call("delegate", invite(delegate, "other"), 400)
	call("owner", invite(owner, "other"), 400)

	direct := `{"action":"direct","name":"peer"}`
	call("owner", direct, 200)
	owner = one("owner").ID
	peer = one("peer").ID
	check("SELECT count(*)=0 FROM safety_current_members")
	call("owner", invite(owner, "other"), 400)
	call("peer", `{"action":"direct","name":"owner"}`, 400)
	call("peer", action("accept", peer), 200)
	check("SELECT count(*)=2 FROM safety_current_members")
	call("owner", invite(owner, "other"), 400)
	call("owner", target("grant", owner, peer), 400)
	call("peer", action("leave", peer), 200)
	empty("owner")
	empty("peer")
	for range 6 {
		call("owner", direct, 200)
		owner = one("owner").ID
		peer = one("peer").ID
		accept := action("accept", peer)
		done := make(chan int, 1)
		go func() { done <- request("peer", "POST", path, accept).Code }()
		call("owner", target("revoke", owner, peer), 200)
		if code := <-done; code != 200 && code != 400 {
			t.Fatalf("race: %d", code)
		}
		call("peer", accept, 400)
		empty("peer")
		empty("owner")
		check("SELECT count(*)=0 FROM safety_current_members")
	}
	call("owner", direct, 200)
	call("peer", action("accept", one("peer").ID), 200)
	exec("DELETE FROM users WHERE id=$1", ids["peer"])
	empty("owner")
	check("SELECT count(*)=0 FROM safety_groups WHERE partner_id IS NOT NULL")
	call("owner", `{"action":"create","name":"closing"}`, 200)
	call("owner", invite(one("owner").ID, "other"), 200)
	call("other", action("accept", one("other").ID), 200)
	exec("DELETE FROM users WHERE id=$1", ids["owner"])
	empty("other")
	check("SELECT count(*)=0 FROM safety_memberships")
}
