package deck

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

func TestDeck(t *testing.T) {
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	check(err)
	port := uint32(l.Addr().(*net.TCPAddr).Port)
	check(l.Close())
	pg, err := pgtest.Start(port, "")
	check(err)
	defer pg.Stop()
	ctx := t.Context()
	db, err := pgxpool.New(ctx, pg.URL)
	check(err)
	defer db.Close()
	check(auth.Migrate(ctx, db))
	for range 2 {
		check(Migrate(ctx, db))
	}
	owner := &auth.User{Name: "Owner", Role: auth.Streamer}
	viewer := &auth.User{Name: "Helper", Role: auth.Viewer}
	for _, u := range []*auth.User{owner, viewer} {
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,$3,'x') RETURNING id", u.Name, u.Name+"@example.com", u.Role).Scan(&u.ID))
	}
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	mux := http.NewServeMux()
	h.Routes(mux)
	call := func(method, path, body string, status int) string {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/me/deck"+path, strings.NewReader(body)))
		if w.Code != status {
			t.Fatalf("%s %s got %d %s", method, path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	call("GET", "", "", 401)
	actor = viewer
	const target = "/helpers/helper"
	const grant = `{"can_triage":true,"can_curate":true}`
	call("PUT", target, grant, 403)
	actor = owner
	if got := call("GET", "", "", 200); !strings.Contains(got, `"command":"!submit"`) || !strings.Contains(got, `"helpers":[]`) {
		t.Fatal(got)
	}
	call("PUT", "", `{"command":"bad command"}`, 400)
	call("PUT", "", `{"command":"!read","enabled":true,"followers_only":true}`, 204)
	call("PUT", target, grant, 503)
	h.Audit = func(context.Context, chat.Action) error { return errors.New("offline") }
	call("PUT", target, grant, 500)
	powers := func(want Powers) {
		t.Helper()
		got, err := HelperPowers(ctx, db, owner.ID, viewer.ID)
		check(err)
		if got != want {
			t.Fatalf("powers: %+v", got)
		}
	}
	powers(Powers{})
	var actions []chat.Action
	h.Audit = func(_ context.Context, a chat.Action) error { actions = append(actions, a); return nil }
	call("PUT", target, grant, 204)
	powers(Powers{Triage: true, Curate: true})
	got := call("GET", "", "", 200)
	for _, field := range []string{`"name":"Helper"`, `"command":"!read"`, `"followers_only":true`} {
		if !strings.Contains(got, field) {
			t.Fatal(got)
		}
	}
	var role string
	check(db.QueryRow(ctx, "SELECT role FROM users WHERE id=$1", viewer.ID).Scan(&role))
	if role != "viewer" {
		t.Fatal(role)
	}
	call("DELETE", target, "", 204)
	powers(Powers{})
	if len(actions) != 2 || actions[0].Type != "deck_grant" || actions[0].UserID != viewer.ID || actions[1].Type != "deck_remove" {
		t.Fatal(actions)
	}
	call("PUT", target, grant, 204)
	_, err = db.Exec(ctx, `WITH seg AS (INSERT INTO deck_segments(channel_id,name) VALUES($1,'first') RETURNING id)
 INSERT INTO deck_items(channel_id,segment_id,kind,url,normalized_url) SELECT $1,id,'link','url','url' FROM seg`, owner.ID)
	check(err)
	_, err = db.Exec(ctx, "DELETE FROM users WHERE id=$1", owner.ID)
	check(err)
	for _, table := range []string{"deck_helpers", "deck_segments", "deck_items", "deck_settings"} {
		var count int
		check(db.QueryRow(ctx, "SELECT count(*) FROM "+table).Scan(&count))
		if count != 0 {
			t.Fatal(table)
		}
	}
}
