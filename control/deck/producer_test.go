package deck

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

func TestProducer(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(sql string, args ...any) { t.Helper(); _, err := db.Exec(ctx, sql, args...); check(err) }
	user := func(name string, role auth.Role) *auth.User {
		u := &auth.User{Name: name, Role: role}
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, name+"@example.com", role).Scan(&u.ID))
		return u
	}
	owner, other := user("Owner", auth.Streamer), user("Other", auth.Streamer)
	helper, admin := user("Helper", auth.Viewer), user("Boss", auth.Admin)
	var segment string
	check(db.QueryRow(ctx, "INSERT INTO deck_segments(channel_id,name) VALUES($1,'Opening') RETURNING id", owner.ID).Scan(&segment))
	add := func(channel, status string, pos int) string {
		var id string
		check(db.QueryRow(ctx, `INSERT INTO deck_items(channel_id,status,position,url,normalized_url,kind,raw_message,extracted_text,enrichment)
 VALUES($1,$2,$3,'https://example.com','https://example.com','article','private message','private body','{"dmca_risk":"high","other":"private"}') RETURNING id`, channel, status, pos).Scan(&id))
		return id
	}
	a, b, c := add(owner.ID, "approved", 0), add(owner.ID, "approved", 1), add(owner.ID, "approved", 2)
	pending, foreign := add(owner.ID, "pending", 0), add(other.ID, "approved", 0)
	exec(`UPDATE deck_items SET segment_id=$2,title_override='Override',moderator_notes='intro',trigger_warning='flashes',
 enrichment='{"summary":"Review","topics":["links"],"credibility":"trade","content_warning":true,"internal":"private"}' WHERE id=$1`, b, segment)
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	h.TokenSecret = []byte(strings.Repeat("x", 32))
	var plays, changes, feeds int
	h.Publish = func(feed, kind, value string) {
		if value != "" {
			t.Fatal("event included content")
		}
		switch {
		case feed == owner.ID && kind == "deck.now_playing":
			plays++
			var count int
			check(db.QueryRow(ctx, `SELECT count(*) FROM deck_items WHERE channel_id=$1 AND status='approved' AND on_screen_at IS NOT NULL`, owner.ID).Scan(&count))
			if count != 1 {
				t.Fatal("play not committed")
			}
		case feed == owner.ID && kind == "deck.changed":
			changes++
		case feed == "deck-"+owner.ID && kind == "deck.changed":
			feeds++
		default:
			t.Fatalf("unexpected event %s on %s", kind, feed)
		}
	}
	mux := http.NewServeMux()
	h.Routes(mux)
	call := func(method, path, body string, status int) string {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/api/channels/owner/deck"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		mux.ServeHTTP(w, req)
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: got %d want %d", method, path, w.Code, status)
		}
		if strings.Contains(w.Body.String(), "private") {
			t.Fatal("private field returned")
		}
		return w.Body.String()
	}
	order := func(ids ...string) []approvedItem {
		t.Helper()
		var result struct{ Items []approvedItem }
		check(json.Unmarshal([]byte(call("GET", "", "", 200)), &result))
		if len(result.Items) != len(ids) {
			t.Fatal("wrong approved count")
		}
		for i, id := range ids {
			if result.Items[i].ID != id {
				t.Fatalf("wrong item at %d", i)
			}
		}
		return result.Items
	}
	const play = `{"action":"play"}`
	const finish = `{"action":"finish"}`
	before := func(target string) string { return `{"action":"before","target":"` + target + `"}` }
	call("GET", "", "", 401)
	actor = other
	call("GET", "", "", 403)
	actor = helper
	exec("INSERT INTO deck_helpers VALUES($1,$2,true,false,false)", owner.ID, helper.ID)
	call("GET", "", "", 403)
	call("POST", "/token", "", 403)
	exec("UPDATE deck_helpers SET can_curate=true")
	if !strings.Contains(call("POST", "/token", "", 200), "events:deck-"+owner.ID) {
		t.Fatal("wrong feed")
	}
	items := order(b, a, c)
	if items[0].Title != "Override" || items[0].Warning != "flashes" || items[0].Notes != "intro" || items[0].Enrichment.Summary != "Review" || !items[0].Enrichment.Warning || items[1].Enrichment.DMCA != "high" || items[1].Enrichment.Summary != "" {
		t.Fatal("missing producer fields")
	}
	call("PUT", "/"+b, play, 403)
	call("PUT", "/"+a, before(a), 400)
	call("PUT", "/"+a, before(foreign), 409)
	call("PUT", "/"+pending, before(a), 409)
	call("PUT", "/"+c, before(a), 204)
	order(b, c, a)
	call("PUT", "/"+c, before(a), 204) // already there, no event
	call("PUT", "/"+a, before(b), 204)
	if order(a, b, c)[0].Segment != "Opening" {
		t.Fatal("did not move to target segment")
	}
	exec("UPDATE deck_helpers SET can_curate=false,can_set_now_playing=true")
	call("PUT", "/"+a, before(c), 403)
	call("PUT", "/"+foreign, play, 409)
	call("PUT", "/"+pending, play, 409)
	call("PUT", "/"+a, play, 204)
	call("PUT", "/"+a, play, 204)
	call("PUT", "/"+b, finish, 409)
	if !order(a, b, c)[0].Playing || plays != 1 || changes != 3 || feeds != 3 {
		t.Fatal("unexpected play or notification")
	}
	// The first play had no opt-in. Enable chapters only for b.
	exec("INSERT INTO deck_settings(channel_id,chapter_on_open) VALUES ($1,true)", owner.ID)
	actor = admin
	call("PUT", "/"+b, play, 204)
	call("PUT", "/"+b, play, 204)
	call("PUT", "/"+a, finish, 409)
	if !order(b, c)[0].Playing {
		t.Fatal("stale finish advanced the deck")
	}
	actor = owner
	call("PUT", "/"+b, finish, 204)
	order(c)
	var completed int
	check(db.QueryRow(ctx, `SELECT count(*) FROM deck_items WHERE channel_id=$1 AND status='played' AND played_at>=on_screen_at`, owner.ID).Scan(&completed))
	if completed != 2 || plays != 2 || changes != 5 || feeds != 5 {
		t.Fatal("wrong history or notifications")
	}
	var marks, matches int
	check(db.QueryRow(ctx, `SELECT count(*),count(*) FILTER (WHERE c.item_id=$1 AND
 c.channel_id=i.channel_id AND c.broadcast='owner.hang' AND c.title='Override'
 AND c.played_at=i.on_screen_at AND c.recording IS NULL)
 FROM vod_chapters c LEFT JOIN deck_items i ON i.id=c.item_id`, b).Scan(&marks, &matches))
	if marks != 1 || matches != 1 {
		t.Fatalf("chapter marks = %d, matched %d", marks, matches)
	}
	exec("DELETE FROM deck_helpers")
	actor = helper
	call("PUT", "/"+c, play, 403)
	call("GET", "", "", 403)
	actor = owner
	exec("UPDATE deck_settings SET enabled=true,chapter_on_open=false WHERE channel_id=$1", owner.ID)
	call("PUT", "/"+c, play, 204)
	check(db.QueryRow(ctx, "SELECT count(*) FROM vod_chapters").Scan(&marks))
	if marks != 1 {
		t.Fatal("disabling chapters did not stop new marks")
	}
}
