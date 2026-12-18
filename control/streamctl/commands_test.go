package streamctl

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/emote"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/points"
)

var commandDB = pgtest.NewTemplate(auth.Migrate, points.Migrate, emote.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { commandDB.Run(m) }

func TestCommands(t *testing.T) {
	db := commandDB.Pool(t)
	ctx := t.Context()
	account := func(name, role string) *auth.User {
		u := &auth.User{Name: name}
		if err := db.QueryRow(ctx, "INSERT INTO users(email,name,password_hash,role) VALUES($1,$2,'x',$3) RETURNING id", name+"@example.com", name, role).Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		return u
	}
	owner := account("Alice", "streamer")
	actor := account("Helper", "viewer")
	platform := account("Mod", "moderator")
	other := account("Other", "streamer")
	exec := func(sql string, args ...any) {
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO channel_moderators(channel_id,user_id) VALUES($1,$2)", owner.ID, actor.ID)
	exec("INSERT INTO emotes(user_id,code,file,content_type,width,height) VALUES($1,'Wave','wave.png','image/png',32,32)", owner.ID)
	var published, audited int
	h := Handler{DB: db, User: func(*http.Request) (*auth.User, error) { return actor, nil },
		Publish: func(id, kind, value string) {
			if id != owner.ID || kind != "mix.changed" {
				t.Fatalf("bad event %s %s", id, kind)
			}
			published++
		}, Audit: func(_ context.Context, a chat.Action) error {
			if a.ModeratorID != actor.ID || a.Channel != "chat:alice.hang" {
				t.Fatalf("audit %+v", a)
			}
			audited++
			return nil
		}}
	mux := http.NewServeMux()
	h.Routes(mux)
	send := func(name, action, value string, status int) {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/channels/"+name+"/commands", strings.NewReader(fmt.Sprintf(`{"action":%q,"value":%q}`, action, value))))
		if w.Code != status || (status == 422 && !strings.Contains(w.Body.String(), "error")) {
			t.Fatalf("%s %s: %d %s", action, value, w.Code, w.Body)
		}
	}
	check := func(condition string) {
		t.Helper()
		var ok bool
		if err := db.QueryRow(ctx, "SELECT "+condition+" FROM users WHERE id=$1", owner.ID).Scan(&ok); err != nil || !ok {
			t.Fatalf("%s: %v", condition, err)
		}
	}
	send("other", "show", "alerts", 403)
	send("alice", "scene", "brb", 200)
	check("presentation->>'screen'='brb' AND mix_layers->>'scenes'='true'")
	send("alice", "show", "names", 200)
	send("alice", "hide", "scenes", 200)
	check("mix_layers->>'names'='true' AND mix_layers->>'scenes'='false'")
	send("alice", "play", "Wave", 200)
	check("mix_layers->>'media'='/api/emotes/alice/wave.png'")
	exec("DELETE FROM channel_moderators WHERE user_id=$1", actor.ID)
	send("alice", "remove", "", 403)
	actor = other
	send("alice", "remove", "", 403)
	actor = platform
	send("alice", "remove", "", 200)
	check("NOT mix_layers ? 'media'")
	actor = owner
	send("alice", "scene", "live", 200)
	check("presentation='{}'")
	send("alice", "play", "https://example.com", 422)
	send("alice", "show", "bogus", 422)
	send("alice", "scene", "bogus", 422)
	send("alice", "unknown", "", 422)
	check("(SELECT count(*) FROM streamctl_commands WHERE status='done')=6 AND (SELECT count(*) FROM streamctl_commands WHERE status='failed' AND reason<>'')=4")
	if published != 6 || audited != 5 {
		t.Fatalf("published %d audited %d", published, audited)
	}
}
