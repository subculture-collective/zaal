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
	// Someone without a channel has no roles to hand out, and two channels to help run.
	helping := func() []held {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/me/roles", nil))
		var body struct{ Channels []held }
		check(json.Unmarshal(w.Body.Bytes(), &body))
		return body.Channels
	}
	actor = ana
	if got := get(200); len(got) != 0 {
		t.Fatalf("roles = %+v", got)
	}
	channels := helping()
	if len(channels) != 2 || channels[0].Channel != "Other" || channels[1].Channel != "Owner" {
		t.Fatalf("channels = %+v", channels)
	}
	if got := channels[1].Roles; len(got) != 2 || got[0].Role != "helper" || got[0].Powers != (Powers{Triage: true, Curate: true}) || got[0].ChangedAt == nil || got[1].Role != "vip" {
		t.Fatalf("Owner's roles = %+v", got)
	}
	// Revoked roles are gone at the next read, and so is a channel that may no longer stream.
	exec("DELETE FROM channel_moderators WHERE channel_id=$1 AND user_id=$2", other.ID, ana.ID)
	if got := helping(); len(got) != 1 || got[0].Channel != "Owner" {
		t.Fatalf("channels = %+v", got)
	}
	exec("UPDATE users SET role='viewer' WHERE id=$1", owner.ID)
	if got := helping(); len(got) != 0 {
		t.Fatalf("channels = %+v", got)
	}
	exec("UPDATE users SET role='streamer' WHERE id=$1", owner.ID)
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
