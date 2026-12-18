package deck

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
	"github.com/subculture-collective/zaal/control/deck/extract"
)

func TestShelves(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(q string, args ...any) { t.Helper(); _, err := db.Exec(ctx, q, args...); check(err) }
	count := func(q string, want int) {
		t.Helper()
		var n int
		check(db.QueryRow(ctx, q).Scan(&n))
		if n != want {
			t.Fatalf("got %d, want %d: %s", n, want, q)
		}
	}
	owner := &auth.User{Name: "Host", Role: auth.Streamer}
	other := &auth.User{Name: "Other", Role: auth.Streamer}
	helper := &auth.User{Name: "Helper", Role: auth.Viewer}
	for _, u := range []*auth.User{owner, other, helper} {
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,$3,'x') RETURNING id", u.Name, u.Name+"@example.com", u.Role).Scan(&u.ID))
	}
	exec("INSERT INTO deck_settings(channel_id,ai_enabled) VALUES($1,true)", other.ID)
	exec("INSERT INTO channel_ai(channel_id,enabled,enabled_by,enabled_at) VALUES($1,true,$1,now())", other.ID)
	exec("INSERT INTO deck_helpers VALUES($1,$2,false,false,true)", other.ID, helper.ID)
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	events := 0
	h.Publish = func(feed, kind, value string) {
		if kind != "deck.changed" || value != "" || feed != other.ID && feed != "deck-"+other.ID {
			t.Fatal("unexpected event")
		}
		count("SELECT count(*) FROM deck_items WHERE status='approved' AND ai_pending", 2)
		events++
	}
	mux := http.NewServeMux()
	h.Routes(mux)
	call := func(method, path string, body any, status int, out any) {
		t.Helper()
		b, err := json.Marshal(body)
		check(err)
		r := httptest.NewRequest(method, path, strings.NewReader(string(b)))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s got %d, want %d", method, path, w.Code, status)
		}
		if strings.Contains(w.Body.String(), "hidden") {
			t.Fatal("leaked extraction")
		}
		if out != nil {
			check(json.Unmarshal(w.Body.Bytes(), out))
		}
	}
	const src = "/api/channels/host/shelves"
	const dst = "/api/channels/other/shelves"
	const read = "/api/shelves/read"
	call("GET", src, nil, 401, nil)
	actor = owner
	var original, copy, public shelf
	call("POST", src, map[string]string{"name": "Show"}, 200, &original)
	first := src + "/" + original.ID
	call("POST", first+"/items", shelfLink{URL: "javascript:alert(1)"}, 400, nil)
	call("POST", first+"/items", shelfLink{URL: "https://example.invalid/a?utm_source=show", Notes: "Read", Segment: "Open"}, 204, nil)
	call("POST", first+"/items", shelfLink{URL: "https://example.invalid/b", Segment: "open"}, 204, nil)
	for range 2 {
		found, err := h.readNext(ctx, func(context.Context, string) (extract.Metadata, error) {
			return extract.Metadata{Kind: "article", Text: "hidden", Title: "Headline"}, nil
		})
		check(err)
		if !found {
			t.Fatal("shelf extraction missing")
		}
	}
	call("GET", first, nil, 200, &original)
	var expired, token map[string]string
	call("POST", first+"/share", nil, 200, &expired)
	call("POST", first+"/share", nil, 200, &token)
	actor = nil
	call("POST", read, expired, 404, nil)
	call("POST", read, map[string]string{"token": strings.Repeat("x", 43)}, 404, nil)
	call("POST", read, token, 200, &public)
	if public.ID != "" || public.Name != "Show" || len(public.Items) != 2 || public.Items[0].ID != "" || public.Items[0].Title != "Headline" || public.Items[0].Notes != "Read" {
		t.Fatal("wrong shared view")
	}
	call("DELETE", first, token, 401, nil)
	actor = other
	call("DELETE", first, token, 403, nil)
	call("POST", dst+"/"+original.ID+"/share", nil, 404, nil)
	call("POST", dst+"/import", token, 200, &copy)
	second := dst + "/" + copy.ID
	actor = owner
	call("DELETE", first+"/share", nil, 204, nil)
	call("POST", read, token, 404, nil)
	actor = other
	call("POST", dst+"/import", token, 404, nil)
	exec("DELETE FROM users WHERE id=$1", owner.ID)
	count("SELECT count(*) FROM deck_shelves", 1)
	count("SELECT count(*) FROM deck_shelf_items", 2)
	actor = helper
	call("GET", second, nil, 200, &copy)
	if copy.ID == original.ID || copy.Shared || len(copy.Items) != 2 || copy.Items[0].ID == original.Items[0].ID || copy.Items[0].Notes != "Read" {
		t.Fatal("copy not independent")
	}
	count("SELECT count(*) FROM deck_items", 0)
	if events != 0 {
		t.Fatal("early publish")
	}
	send := second + "/send"
	batch := map[string][]string{"ids": {copy.Items[1].ID, copy.Items[0].ID}}
	call("POST", send, batch, 403, nil)
	exec("UPDATE deck_helpers SET can_triage=true")
	h.Audit = func(context.Context, chat.Action) error { return errors.New("offline") }
	call("POST", send, map[string][]string{"ids": {original.Items[0].ID}}, 404, nil)
	call("POST", send, batch, 500, nil)
	count("SELECT count(*) FROM deck_items", 0)
	count("SELECT count(*) FROM deck_segments", 0)
	if events != 0 {
		t.Fatal("published rolled back transfer")
	}
	h.Audit = func(_ context.Context, a chat.Action) error {
		if a.Type != "deck_approve" || a.ModeratorID != helper.ID {
			t.Fatal("unexpected audit")
		}
		return nil
	}
	call("POST", send, batch, 204, nil)
	call("POST", send, batch, 409, nil)
	if events != 2 {
		t.Fatalf("got %d events", events)
	}
	count("SELECT count(*) FROM deck_items", 2)
	count(`SELECT count(*) FROM deck_items i JOIN deck_segments s ON s.id=i.segment_id JOIN users u ON i.approver_id=u.id
 WHERE u.name='Helper' AND i.approved_at IS NOT NULL AND i.kind='article' AND i.extracted_text='hidden'
 AND i.enrichment->>'dmca_risk'='low' AND s.name='Open'
 AND (i.position=1 OR (i.position=0 AND i.moderator_notes='Read' AND i.normalized_url='https://example.invalid/a'))`, 2)
	count("SELECT count(*) FROM deck_segments", 1)
	call("DELETE", second, nil, 204, nil)
	count("SELECT count(*) FROM deck_shelf_items", 0)
	count("SELECT count(*) FROM deck_items", 2)
}
