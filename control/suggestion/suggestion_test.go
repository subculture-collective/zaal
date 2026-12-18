package suggestion

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

var fixture = pgtest.NewTemplate(auth.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { fixture.Run(m) }

func TestBoard(t *testing.T) {
	pool := fixture.Pool(t)
	ctx := t.Context()
	users := map[string]*auth.User{}
	for name, role := range map[string]string{"alice": "streamer", "bob": "viewer", "carol": "viewer", "dave": "streamer", "eve": "moderator"} {
		u := &auth.User{Name: name}
		if err := pool.QueryRow(ctx, `INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,'x',$3) RETURNING id`, name, name+"@example.org", role).Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		users[name] = u
	}
	if _, err := pool.Exec(ctx, "INSERT INTO channel_moderators(channel_id,user_id) VALUES($1,$2)", users["alice"].ID, users["carol"].ID); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	var audit []chat.Action
	fail := true
	Routes(mux, pool, func(r *http.Request) (*auth.User, error) { return users[r.Header.Get("Actor")], nil }, func(ctx context.Context, a chat.Action) error {
		if fail {
			return errors.New("unavailable")
		}
		audit = append(audit, a)
		return nil
	})
	do := func(actor, method, path, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/api/channels/"+path, strings.NewReader(body))
		req.Header.Set("Actor", actor)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s %s: got %d, want %d", actor, method, path, w.Code, status)
		}
		return w.Body.String()
	}
	const board = "alice/suggestions"
	list := func(actor string) []item {
		var result struct{ Items []item }
		if err := json.Unmarshal([]byte(do(actor, "GET", board, "", 200)), &result); err != nil {
			t.Fatal(err)
		}
		return result.Items
	}
	const post = `{"body":"More interviews"}`
	do("", "POST", board, post, 401)
	do("bob", "POST", board, `{"body":"  "}`, 400)
	do("bob", "POST", board, post, 204)
	id := list("")[0].ID
	path := board + "/" + id
	do("", "PUT", path+"/vote", "", 401)
	do("bob", "PUT", "dave/suggestions/"+id+"/vote", "", 404)
	for range 2 {
		do("bob", "PUT", path+"/vote", "", 204)
	}
	do("alice", "PUT", path+"/vote", "", 204)
	if s := list("bob")[0]; !s.Voted || s.Votes != 2 {
		t.Fatal(s)
	}
	const decision = `{"status":"planned","note":"Next week"}`
	do("carol", "PATCH", path, decision, 403)
	do("alice", "PATCH", path, `{"status":"bogus","note":"Never"}`, 400)
	do("alice", "PATCH", path, decision, 204)
	if s := list("")[0]; s.Voted || s.Status != "planned" || s.Note != "Next week" {
		t.Fatal(s)
	}
	do("bob", "DELETE", path, "", 403)
	do("carol", "DELETE", "dave/suggestions/"+id, "", 403)
	do("carol", "DELETE", path, "", 500)
	if len(list("")) != 1 {
		t.Fatal("lost suggestion without audit")
	}
	fail = false
	do("carol", "DELETE", path, "", 204)
	if len(list("")) != 0 || len(audit) != 1 {
		t.Fatal("expected audited removal")
	}
	if a := audit[0]; a.ID != id || a.Type != "removeSuggestion" || a.ModeratorID != users["carol"].ID || a.UserID != users["bob"].ID || a.Channel != "chat:alice.hang" {
		t.Fatalf("audit %+v", a)
	}
	do("bob", "POST", board, post, 204)
	do("eve", "DELETE", board+"/"+list("")[0].ID, "", 204)
	var remaining int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM suggestion_votes").Scan(&remaining); err != nil || remaining != 0 {
		t.Fatal(remaining, err)
	}
}
