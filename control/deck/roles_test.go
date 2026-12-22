package deck

import (
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

func TestRoles(t *testing.T) {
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
	check(Migrate(ctx, db))
	user := func(name string, role auth.Role) *auth.User {
		u := &auth.User{Name: name, Role: role}
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, name+"@example.com", role).Scan(&u.ID))
		return u
	}
	owner, other := user("Owner", auth.Streamer), user("Other", auth.Streamer)
	ana, Ben := user("ana", auth.Viewer), user("Ben", auth.Viewer)
	exec := func(query string, args ...any) {
		t.Helper()
		_, err := db.Exec(ctx, query, args...)
		check(err)
	}
	exec("INSERT INTO channel_moderators VALUES($1,$2)", owner.ID, Ben.ID)
	exec("INSERT INTO channel_vips VALUES($1,$2)", owner.ID, ana.ID)
	exec("INSERT INTO deck_helpers(channel_id,user_id,can_triage,can_set_now_playing,can_curate) VALUES($1,$2,true,false,true)", owner.ID, ana.ID)
	// A grant from before the dates were recorded, and one in another channel.
	exec("UPDATE channel_vips SET changed_at=NULL")
	exec("INSERT INTO channel_moderators VALUES($1,$2)", other.ID, ana.ID)

	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	mux := http.NewServeMux()
	h.Routes(mux)
	get := func(status int) []grant {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/me/roles", nil))
		if w.Code != status {
			t.Fatalf("got %d %s", w.Code, w.Body)
		}
		var body struct{ Roles []grant }
		check(json.Unmarshal(w.Body.Bytes(), &body))
		return body.Roles
	}
	get(401)
	actor = ana
	get(403)
	actor = owner
	got := get(200)
	if len(got) != 3 {
		t.Fatalf("roles = %+v", got)
	}
	helper, vip, moderator := got[0], got[1], got[2]
	if helper.Name != "ana" || helper.Role != "helper" || helper.ChangedAt == nil || helper.Powers != (Powers{Triage: true, Curate: true}) {
		t.Fatalf("helper = %+v", helper)
	}
	if vip.Name != "ana" || vip.Role != "vip" || vip.ChangedAt != nil {
		t.Fatalf("vip = %+v", vip)
	}
	if moderator.Name != "Ben" || moderator.Role != "moderator" || moderator.ChangedAt == nil {
		t.Fatalf("moderator = %+v", moderator)
	}
}
