package deck

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/golang-jwt/jwt/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
)

func TestTriage(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(sql string, args ...any) { t.Helper(); _, err := db.Exec(ctx, sql, args...); check(err) }
	user := func(name, role string) *auth.User {
		u := &auth.User{Name: name}
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, name+"@example.com", role).Scan(&u.ID))
		return u
	}
	owner, other := user("Owner", "streamer"), user("Other", "streamer")
	helper, mod, platform, admin := user("Helper", "viewer"), user("Mod", "viewer"), user("Platform", "moderator"), user("Boss", "admin")
	add := func(channel, url string) string {
		var id string
		check(db.QueryRow(ctx, `INSERT INTO deck_items(channel_id,url,normalized_url,kind,raw_message,extracted_text,thumbnail)
 VALUES($1,$2,$2,'article','private chat','private body','private thumbnail') RETURNING id`, channel, url).Scan(&id))
		return id
	}
	first := add(owner.ID, "https://example.com/first")
	exec("UPDATE deck_items SET submitted_at=now()-interval '1 hour'")
	last := add(owner.ID, "https://example.com/last")
	outside := add(other.ID, "https://example.com/private")
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	h.TokenSecret = []byte(strings.Repeat("x", 32))
	var feeds []string
	h.Publish = func(feed, kind, value string) {
		if kind != "deck.changed" || value != "" {
			t.Fatal("unexpected publication")
		}
		feeds = append(feeds, feed)
	}
	var actions []chat.Action
	h.Audit = func(_ context.Context, a chat.Action) error { actions = append(actions, a); return nil }
	mux := http.NewServeMux()
	h.Routes(mux)
	call := func(method, path, body string, status int) string {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/api/channels/OWNER/triage"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		mux.ServeHTTP(w, r)
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: got %d want %d", method, path, w.Code, status)
		}
		if strings.Contains(w.Body.String(), "private") {
			t.Fatal("returned private data")
		}
		return w.Body.String()
	}
	const approve = `{"action":"approve","notes":"check source","trigger_warning":"flashes","segment":"Opening"}`
	const reject = `{"action":"reject","segment":"opening"}`
	denied := func(status int) {
		t.Helper()
		call("HEAD", "", "", status)
		call("GET", "", "", status)
		call("POST", "/token", "", status)
		call("PUT", "/"+last, approve, status)
	}
	denied(401)
	actor = other
	denied(403)
	actor = helper
	exec("INSERT INTO deck_helpers VALUES($1,$2,false,true,true),($3,$2,true,false,false)", owner.ID, helper.ID, other.ID)
	denied(403)
	exec("UPDATE deck_helpers SET can_triage=true")
	call("HEAD", "", "", 204)
	var grant struct{ Token, Channel string }
	check(json.Unmarshal([]byte(call("POST", "/token", "", 200)), &grant))
	claims := jwt.MapClaims{}
	_, err := jwt.ParseWithClaims(grant.Token, claims, func(*jwt.Token) (any, error) { return h.TokenSecret, nil }, jwt.WithExpirationRequired())
	check(err)
	channels := claims["channels"].([]any)
	if grant.Channel != "events:deck-"+owner.ID || len(channels) != 1 || channels[0] != grant.Channel || claims["sub"] != "" || claims["meta"] != nil {
		t.Fatal("wrong event scope")
	}
	exec("DELETE FROM deck_helpers WHERE channel_id=$1", owner.ID)
	denied(403)
	actor = mod
	exec("INSERT INTO channel_moderators(channel_id,user_id) VALUES($1,$2)", owner.ID, mod.ID)
	call("GET", "", "", 200)
	exec("DELETE FROM channel_moderators")
	denied(403)
	for _, actor = range []*auth.User{platform, admin, owner} {
		var q struct{ Items []pending }
		check(json.Unmarshal([]byte(call("GET", "", "", 200)), &q))
		if len(q.Items) != 2 || q.Items[0].ID != last || q.Items[1].ID != first {
			t.Fatal(q)
		}
	}
	call("PUT", "/"+last, `{"action":"played"}`, 400)
	call("PUT", "/"+last, `{"action":"approve","notes":"`+strings.Repeat("a", 1001)+`"}`, 400)
	call("PUT", "/"+outside, approve, 409)
	audit := h.Audit
	h.Audit = func(context.Context, chat.Action) error { return errors.New("offline") }
	call("PUT", "/"+last, approve, 500)
	h.Audit = audit
	if len(feeds) != 0 || strings.Contains(call("GET", "", "", 200), "Opening") {
		t.Fatal("failed write escaped")
	}
	actor = platform
	call("PUT", "/"+last, approve, 204)
	actor = owner
	call("PUT", "/"+last, reject, 409)
	if got := call("GET", "", "", 200); strings.Contains(got, last) || !strings.Contains(got, "Opening") {
		t.Fatal(got)
	}
	call("PUT", "/"+first, reject, 204)
	var ok bool
	check(db.QueryRow(ctx, `SELECT
 EXISTS(SELECT FROM deck_items JOIN deck_segments s ON segment_id=s.id WHERE deck_items.id=$1 AND status='approved' AND approver_id=$2 AND approved_at IS NOT NULL AND moderator_notes='check source' AND trigger_warning='flashes' AND s.name='Opening')
 AND EXISTS(SELECT FROM deck_items WHERE id=$3 AND status='rejected' AND approver_id IS NULL AND rejected_at IS NOT NULL)
 AND (SELECT count(*) FROM deck_segments)=1 AND (SELECT status FROM deck_items WHERE id=$4)='pending'`, last, platform.ID, first, outside).Scan(&ok))
	if !ok || len(actions) != 2 || actions[0].Type != "deck_approve" || actions[1].Type != "deck_reject" || len(feeds) != 4 || feeds[0] != owner.ID || feeds[1] != "deck-"+owner.ID {
		t.Fatal("decision or notification mismatch")
	}
}
