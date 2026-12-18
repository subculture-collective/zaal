package deck

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/vod"
)

type discordTransport func(*http.Request) (*http.Response, error)

func (f discordTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestShowNotes(t *testing.T) {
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
	owner, other, helper := user("Owner", auth.Streamer), user("Boss", auth.Admin), user("Helper", auth.Viewer)
	exec("INSERT INTO deck_helpers VALUES($1,$2,true,true,true)", owner.ID, helper.ID)
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	rec := vod.New(nil, "", nil).WithStats(db)
	const origin = "https://watch.example/"
	check(h.ConfigureNotes(rec, origin, ""))
	mux := http.NewServeMux()
	h.Routes(mux)
	const (
		notes    = "/api/channels/owner/deck/notes"
		settings = "/api/me/deck/discord"
		send     = notes + "/discord"
		hook     = "https://discord.com/api/webhooks/123/offline_TOKEN-42"
		body     = `{"url":"` + hook + `"}`
	)
	call := func(method, path, data string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(data))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != status || status != 405 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: got %d want %d", method, path, w.Code, status)
		}
		result := w.Body.String()
		if strings.Contains(result, "private") || strings.Contains(result, "TOKEN") || strings.Contains(result, "discord.com") {
			t.Fatal("private data returned")
		}
		return result
	}
	call("GET", notes, "", 401)
	actor = helper
	call("GET", notes, "", 403)
	call("PUT", settings, body, 403)
	call("POST", send, "", 403)
	actor = other
	call("GET", notes, "", 403)
	call("POST", send, "", 403)
	actor = owner
	call("GET", notes+"?format=xml", "", 400)
	if got := call("GET", notes+"?format=json", "", 200); strings.TrimSpace(got) != `{"items":[]}` {
		t.Fatal("expected empty list")
	}
	call("PUT", settings, body, 503)
	call("POST", send, "", 503)

	file := filepath.Join(t.TempDir(), "key")
	check(os.WriteFile(file, []byte("bad-key"), 0600))
	if err := h.ConfigureNotes(rec, origin, file); err == nil || strings.Contains(err.Error(), "bad-key") {
		t.Fatal("bad key handling")
	}
	check(os.WriteFile(file, []byte(strings.Repeat("ab", 32)+"\n"), 0600))
	check(h.ConfigureNotes(rec, origin, file))
	var posted []string
	status := 204
	h.notes.client.Transport = discordTransport(func(r *http.Request) (*http.Response, error) {
		defer r.Body.Close()
		if r.Method != "POST" || r.URL.String() != hook || r.Header.Get("Content-Type") != "application/json" {
			t.Fatal("unexpected request or redirect")
		}
		var payload struct {
			Content  string
			Mentions struct{ Parse []string } `json:"allowed_mentions"`
		}
		check(json.NewDecoder(r.Body).Decode(&payload))
		if payload.Mentions.Parse == nil || len(payload.Mentions.Parse) != 0 {
			t.Fatal("mentions enabled")
		}
		posted = append(posted, payload.Content)
		if status == 0 {
			return nil, errors.New(hook)
		}
		return &http.Response{StatusCode: status, Header: http.Header{"Location": {"https://elsewhere.invalid/"}}, Body: io.NopCloser(strings.NewReader(hook))}, nil
	})
	call("POST", send, "", 409)
	for _, bad := range []string{
		strings.Replace(hook, "https:", "http:", 1), strings.Replace(hook, "discord.com", "discord.com.evil.invalid", 1),
		strings.Replace(hook, "discord.com", "user@discord.com", 1), strings.Replace(hook, "discord.com", "discord.com:443", 1),
		strings.Replace(hook, "123", "../123", 1), strings.Replace(hook, "123", "abc", 1),
		hook + "/", hook + "?x", hook + "#", hook + "%2F", hook + "/more",
	} {
		call("PUT", settings, `{"url":"`+bad+`"}`, 400)
	}
	call("PUT", settings, body, 204)
	call("POST", send, "", 409)
	var sealed []byte
	check(db.QueryRow(ctx, "SELECT sealed_url FROM deck_discord WHERE channel_id=$1", owner.ID).Scan(&sealed))
	if bytes.Contains(sealed, []byte("TOKEN")) {
		t.Fatal("plaintext stored")
	}
	// A copied row cannot authorize a post from a different channel.
	exec("INSERT INTO deck_discord VALUES ($1,$2)", other.ID, sealed)
	actor = other
	exec("INSERT INTO deck_items(channel_id,status,kind,url,normalized_url,title) VALUES($1,'played','link','https://example.org','url','private')", other.ID)
	call("POST", "/api/channels/boss/deck/notes/discord", "", 409)
	actor = owner
	add := func(status, title string, seconds int) string {
		var id string
		check(db.QueryRow(ctx, `INSERT INTO deck_items(channel_id,status,kind,url,normalized_url,title,played_at,moderator_notes)
 VALUES($1,$2,'link','https://example.org/a(b)','url',$3,now()::date + $4 * interval '1 second','private') RETURNING id`, owner.ID, status, title, seconds).Scan(&id))
		return id
	}
	add("pending", "private", 0)
	add("rejected", "private", 0)
	add("approved", "private", 0)
	last := add("played", "Same", 3)
	first := add("played", "Same", 1)
	middle := add("played", "Other", 2)
	exec(`UPDATE deck_items SET title_override='[Offline]',enrichment='{"summary":"Hello @everyone 👋","other":"private"}' WHERE id=$1`, middle)
	exec(`INSERT INTO vod_chapters(item_id,channel_id,broadcast,played_at,title,recording,offset_ms) VALUES
 ($1,$3,'owner.hang',now(),'Same','R+& 1',12399), ($2,$3,'owner.hang',now(),'Same','R+& 1',0)`, first, last, owner.ID)
	var result struct{ Items []note }
	check(json.Unmarshal([]byte(call("GET", notes+"?format=json", "", 200)), &result))
	const link = origin + "?broadcast=owner.hang&recording=R%2B%26+1&t="
	items := result.Items
	if len(items) != 3 || items[0].ID != first || items[0].RecordingURL != link+"12" || items[1].RecordingURL != "" || items[1].Summary != "Hello @everyone 👋" || items[2].RecordingURL != link+"0" {
		t.Fatal("wrong played list or chapter match")
	}
	md := call("GET", notes+"?format=md", "", 200)
	if !strings.Contains(md, `\[Offline\]`) || !strings.Contains(md, "[Recording](<"+link+"12>)") || !strings.Contains(md, "[Source](<https://example.org/a(b)>)") {
		t.Fatal("missing Markdown content")
	}
	call("GET", send, "", 405)
	call("POST", send, body, 400)
	r := httptest.NewRequest("POST", send, nil)
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 403 {
		t.Fatal("cross-site request accepted")
	}
	if len(posted) != 0 {
		t.Fatal("unexpected export")
	}
	call("POST", send, "", 204)
	if len(posted) != 1 || posted[0]+"\n" != md {
		t.Fatal("Discord list differs from download")
	}
	for _, status = range []int{307, 400, 0} {
		call("POST", send, "", 502)
	}
	if len(posted) != 4 {
		t.Fatal("redirect or retry")
	}
	exec("UPDATE deck_items SET url=$1 WHERE id=$2", "https://example.org/"+strings.Repeat("a", 1990), last)
	call("POST", send, "", 422)
	if len(posted) != 4 {
		t.Fatal("sent part of a list containing an oversized link")
	}
	exec(`UPDATE deck_items SET url=$1,title=$1,enrichment=jsonb_build_object('summary',$1::text) WHERE id=$2`, hook, first)
	call("GET", notes, "", 200)
	call("GET", notes+"?format=json", "", 200)
	call("DELETE", settings, "", 204)
	call("POST", send, "", 409)
}

func TestDiscordMessages(t *testing.T) {
	n := note{Title: "News", URL: "https://example.org", RecordingURL: "https://watch.example/?broadcast=owner.hang&recording=one&t=15", Summary: "a"}
	n.Summary += strings.Repeat("x", 2000-discordLength(n.markdown()))
	parts := discordMessages([]note{n, n})
	if len(parts) != 2 || parts[0] != n.markdown() || parts[1] != parts[0] {
		t.Fatal("exact size should fit")
	}
	n.Title = strings.Repeat("月", 1980)
	n.Summary = strings.Repeat("😀", 2001) + " 終"
	parts = discordMessages([]note{n})
	for _, part := range parts {
		if part == "" || !utf8.ValidString(part) || len(utf16.Encode([]rune(part))) > 2000 {
			t.Fatal("invalid Unicode split")
		}
	}
	joined := strings.Join(parts, " ")
	if strings.Count(joined, "😀") != 2001 || !strings.Contains(joined, "[Recording](<"+n.RecordingURL+">)") || !strings.Contains(joined, "[Source](<"+n.URL+">)") || !strings.HasSuffix(joined, "終") {
		t.Fatal("lost text or split a link")
	}
}
