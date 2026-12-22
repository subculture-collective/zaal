package channel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/internal/testbucket"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/internal/ratelimit"
)

func statusOf(err error) int {
	if e, ok := errors.AsType[*httpError](err); ok {
		return e.status
	}
	return 0
}

func TestCheckTidies(t *testing.T) {
	got, err := Check(Info{
		Stream: Stream{
			Title:    "  Any% tonight  ",
			Category: "Speedrunning",
			Tags:     []string{"PB", " ", "pb", "Élan", "日本語"},
			Language: "en",
		},
		About:  " Hi.\nI speedrun. ",
		Links:  []Link{{"", ""}, {"", "https://example.com/me"}, {"Shop", "http://example.com/shop"}},
		Panels: []Panel{{}, {Title: "Rules", Text: "Be kind.\n\nNo spoilers.", ImageURL: "https://example.com/r.png", LinkURL: "https://example.com/rules"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	want := Info{
		Stream: Stream{Title: "Any% tonight", Category: "Speedrunning", Tags: []string{"PB", "Élan", "日本語"}, Language: "en"},
		About:  "Hi.\nI speedrun.",
		Links:  []Link{{"https://example.com/me", "https://example.com/me"}, {"Shop", "http://example.com/shop"}},
		Panels: []Panel{{Title: "Rules", Text: "Be kind.\n\nNo spoilers.", ImageURL: "https://example.com/r.png", LinkURL: "https://example.com/rules"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("Check = %+v\nwant %+v", got, want)
	}
	if got, err := Check(Info{}); err != nil || got.Tags == nil || got.Links == nil || got.Panels == nil {
		t.Fatalf("Check of nothing = %+v, %v", got, err)
	}
}

func TestCheckRefuses(t *testing.T) {
	many := func(n int, s string) []string {
		out := make([]string, n)
		for i := range out {
			out[i] = s + strings.Repeat("x", i)
		}
		return out
	}
	for name, info := range map[string]Info{
		"long title":        {Stream: Stream{Title: strings.Repeat("é", MaxTitle+1)}},
		"title on 2 lines":  {Stream: Stream{Title: "a\nb"}},
		"long category":     {Stream: Stream{Category: strings.Repeat("c", MaxCategory+1)}},
		"tag with a space":  {Stream: Stream{Tags: []string{"two words"}}},
		"tag with a hash":   {Stream: Stream{Tags: []string{"#tag"}}},
		"long tag":          {Stream: Stream{Tags: []string{strings.Repeat("t", MaxTag+1)}}},
		"too many tags":     {Stream: Stream{Tags: many(MaxTags+1, "t")}},
		"language":          {Stream: Stream{Language: "English"}},
		"language case":     {Stream: Stream{Language: "EN"}},
		"long about":        {About: strings.Repeat("a", MaxAbout+1)},
		"control in about":  {About: "a\x00b"},
		"long rules":        {Rules: strings.Repeat("r", MaxRules+1)},
		"control in rules":  {Rules: "a\x00b"},
		"javascript link":   {Links: []Link{{"x", "javascript:alert(1)"}}},
		"link without url":  {Links: []Link{{"Shop", ""}}},
		"link with user":    {Links: []Link{{"x", "https://me:pw@example.com/"}}},
		"long link":         {Links: []Link{{"x", "https://example.com/" + strings.Repeat("a", MaxURL)}}},
		"too many links":    {Links: []Link{{"a", "https://a.example"}, {"b", "https://b.example"}, {"c", "https://c.example"}, {"d", "https://d.example"}, {"e", "https://e.example"}, {"f", "https://f.example"}}},
		"data panel image":  {Panels: []Panel{{Title: "x", ImageURL: "data:image/png;base64,AAAA"}}},
		"http panel image":  {Panels: []Panel{{Title: "x", ImageURL: "http://example.com/a.png"}}},
		"panel only a link": {Panels: []Panel{{LinkURL: "https://example.com"}}},
		"long panel text":   {Panels: []Panel{{Text: strings.Repeat("p", MaxPanelTxt+1)}}},
		"too many panels":   {Panels: make([]Panel, MaxPanels+1)},
	} {
		if name == "too many panels" {
			for i := range info.Panels {
				info.Panels[i].Title = "p"
			}
		}
		if _, err := Check(info); statusOf(err) != http.StatusBadRequest {
			t.Errorf("%s: err = %v, want 400", name, err)
		}
	}
}

type channelTest struct {
	t     *testing.T
	pool  *pgxpool.Pool
	store testbucket.Bucket
	h     *Handler
	mux   *http.ServeMux
	users map[string]string
}

// Run channel migrations twice to check that the second pass is a no-op.
var channelDB = pgtest.NewTemplate(auth.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { channelDB.Run(m) }

func newChannelTest(t *testing.T) *channelTest {
	t.Helper()
	pool := channelDB.Pool(t)
	ctx := context.Background()
	// follow imports channel, so stub the columns read by the public header here.
	if _, err := pool.Exec(ctx, "CREATE TABLE follows (follower_id uuid, channel_id uuid)"); err != nil {
		t.Fatal(err)
	}
	ct := &channelTest{t: t, pool: pool, store: testbucket.Bucket{}, users: map[string]string{}}
	for name, role := range map[string]auth.Role{"Alice_1": auth.Streamer, "bob_2": auth.Streamer, "viewer_3": auth.Viewer, "admin_5": auth.Admin} {
		var id string
		if err := pool.QueryRow(ctx, "INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, 'x', $3) RETURNING id",
			name+"@example.com", name, role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ct.users[name] = id
	}
	ct.h = New(pool, ct.store, func(r *http.Request) (*auth.User, error) {
		id := r.Header.Get("X-Test-User")
		if id == "" {
			return nil, nil
		}
		u := &auth.User{ID: id}
		err := pool.QueryRow(r.Context(), "SELECT name, role FROM users WHERE id = $1", id).Scan(&u.Name, &u.Role)
		return u, err
	})
	ct.mux = http.NewServeMux()
	ct.h.Routes(ct.mux)
	return ct
}

func (ct *channelTest) do(method, path, user string, body any) *httptest.ResponseRecorder {
	ct.t.Helper()
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			ct.t.Fatal(err)
		}
		reader = bytes.NewReader(data)
	}
	r := httptest.NewRequest(method, path, reader)
	if body != nil {
		r.Header.Set("Content-Type", "application/json")
	}
	if user != "" {
		r.Header.Set("X-Test-User", ct.users[user])
	}
	w := httptest.NewRecorder()
	ct.mux.ServeHTTP(w, r)
	return w
}

func (ct *channelTest) get(channel string) Info {
	ct.t.Helper()
	w := ct.do("GET", "/api/channels/"+channel+"/info", "", nil)
	if w.Code != http.StatusOK {
		ct.t.Fatalf("get %s: %d %s", channel, w.Code, w.Body)
	}
	var info Info
	if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil {
		ct.t.Fatal(err)
	}
	return info
}

func TestSaveRecordsWhatChanged(t *testing.T) {
	ct := newChannelTest(t)
	var actions []chat.Action
	ct.h.Audit = func(_ context.Context, a chat.Action) error { actions = append(actions, a); return nil }
	save := func(user string, info Info) int {
		t.Helper()
		return ct.do("PUT", "/api/channels/alice_1/info", user, info).Code
	}
	info := Info{Stream: Stream{Title: "Any%", Category: "Speedrunning", Tags: []string{"PB", "Chill"}, Mature: true}}
	if code := save("Alice_1", info); code != http.StatusOK {
		t.Fatal(code)
	}
	// Nothing the log covers changes: no entry.
	info.About = "I speedrun."
	if code := save("Alice_1", info); code != http.StatusOK {
		t.Fatal(code)
	}
	// An admin's save is recorded under the admin's name.
	info.Title, info.Tags, info.Mature = "100%", nil, false
	if code := save("admin_5", info); code != http.StatusOK {
		t.Fatal(code)
	}
	want := [][]chat.Change{
		{{Field: "title", Old: "", New: "Any%"}, {Field: "category", Old: "", New: "Speedrunning"},
			{Field: "tags", Old: "", New: "PB, Chill"}, {Field: "mature", Old: "false", New: "true"}},
		{{Field: "title", Old: "Any%", New: "100%"}, {Field: "tags", Old: "PB, Chill", New: ""},
			{Field: "mature", Old: "true", New: "false"}},
	}
	if len(actions) != 2 || !reflect.DeepEqual(actions[0].Changes, want[0]) || !reflect.DeepEqual(actions[1].Changes, want[1]) {
		t.Fatalf("actions %+v", actions)
	}
	if a := actions[1]; a.Type != "channel_info" || a.Channel != "chat:alice_1.hang" || a.ModeratorID != ct.users["admin_5"] || a.Moderator != "admin_5" {
		t.Fatalf("action %+v", a)
	}
	// A save stands even when the log is down: the title must not wait on chat.
	ct.h.Audit = func(context.Context, chat.Action) error { return errors.New("offline") }
	info.Title = "Kept"
	if code := save("Alice_1", info); code != http.StatusOK {
		t.Fatal(code)
	}
	if got := ct.get("alice_1").Title; got != "Kept" {
		t.Fatalf("title %q", got)
	}
}

func TestStreamerSavesAndAnyoneReadsInfo(t *testing.T) {
	ct := newChannelTest(t)

	// Nothing saved yet: every field, empty.
	w := ct.do("GET", "/api/channels/alice_1/info", "", nil)
	if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) !=
		`{"title":"","category":"","tags":[],"language":"","mature":false,"avatar_url":"","about":"","links":[],"panels":[],"rules":"","rules_version":0,"accent":"","banner_url":"","followers":0}` {
		t.Fatalf("empty info: %d %s", w.Code, w.Body)
	}

	saved := Info{
		Stream: Stream{Title: "Any% tonight", Category: "Speedrunning", Tags: []string{"PB", "Chill"}, Language: "en", Mature: true},
		About:  "I speedrun.\nMostly platformers.",
		Links:  []Link{{"Shop", "https://example.com/shop"}},
		Panels: []Panel{{Title: "Rules", Text: "Be kind.", ImageURL: "https://example.com/rules.png", LinkURL: "https://example.com/rules"}},
		Rules:  "Be kind.\nNo spoilers.",
	}
	w = ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", saved)
	if w.Code != http.StatusOK {
		t.Fatalf("save: %d %s", w.Code, w.Body)
	}
	// The first rules are version 1.
	saved.RulesVersion = 1
	if got := ct.get("alice_1"); !reflect.DeepEqual(got, saved) {
		t.Fatalf("read back %+v, want %+v", got, saved)
	}

	// Saving again replaces everything; an admin may do it too.
	saved = Info{Stream: Stream{Title: "Off today", Tags: []string{}}, Links: []Link{}, Panels: []Panel{}}
	if w := ct.do("PUT", "/api/channels/alice_1/info", "admin_5", saved); w.Code != http.StatusOK {
		t.Fatalf("admin save: %d %s", w.Code, w.Body)
	}
	// Removing the rules is a change too.
	saved.RulesVersion = 2
	if got := ct.get("alice_1"); !reflect.DeepEqual(got, saved) {
		t.Fatalf("after the admin = %+v", got)
	}

	// The directory reads the stream part of saved channels only.
	streams, err := Streams(t.Context(), ct.pool, []string{"alice_1.hang", "bob_2.hang", "nobody.hang", "alice_1"})
	if err != nil {
		t.Fatal(err)
	}
	if want := map[string]Stream{"alice_1.hang": {Title: "Off today", Tags: []string{}}}; !reflect.DeepEqual(streams, want) {
		t.Fatalf("streams = %+v", streams)
	}
}

func TestCheckLeavesTheAvatarToUploads(t *testing.T) {
	for _, sent := range []string{"https://example.com/a.png", "http://example.com/a.png", "javascript:alert(1)", "/a.png"} {
		got, err := Check(Info{Stream: Stream{Title: "t", AvatarURL: sent}})
		if err != nil || got.AvatarURL != "" || got.Title != "t" {
			t.Errorf("Check with avatar_url %q = %+v, %v; want it dropped without an error", sent, got, err)
		}
	}
}

func TestCheckKeepsRulesWithinTheLimit(t *testing.T) {
	got, err := Check(Info{Rules: "  " + strings.Repeat("é", MaxRules) + "\n ", RulesVersion: 9})
	if err != nil {
		t.Fatal(err)
	}
	// Trimmed, counted in characters, and the sender's version is dropped.
	if got.Rules != strings.Repeat("é", MaxRules) || got.RulesVersion != 0 {
		t.Fatalf("Check = %d characters, version %d", len([]rune(got.Rules)), got.RulesVersion)
	}
}

func TestRulesVersionCountsChangesToTheText(t *testing.T) {
	ct := newChannelTest(t)
	save := func(title, rules string, sent int) Info {
		t.Helper()
		w := ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", Info{Stream: Stream{Title: title}, Rules: rules, RulesVersion: sent})
		if w.Code != http.StatusOK {
			t.Fatalf("save: %d %s", w.Code, w.Body)
		}
		var answered Info
		if err := json.Unmarshal(w.Body.Bytes(), &answered); err != nil {
			t.Fatal(err)
		}
		if read := ct.get("alice_1"); read.Rules != answered.Rules || read.RulesVersion != answered.RulesVersion {
			t.Fatalf("saved %q v%d, read back %q v%d", answered.Rules, answered.RulesVersion, read.Rules, read.RulesVersion)
		}
		return answered
	}
	for _, step := range []struct {
		title, rules string
		sent, want   int
	}{
		// A channel that never had rules stays at 0, whatever else is saved.
		{"one", "", 0, 0},
		{"two", "", 7, 0},
		// Writing the rules is version 1; the same text under another title is still 1.
		{"two", "Be kind.", 7, 1},
		{"three", "Be kind.", 0, 1},
		// Each edit counts, and so do the rules going and coming back.
		{"three", "Be kind. No spoilers.", 0, 2},
		{"three", "", 0, 3},
		{"three", "Be kind.", 0, 4},
	} {
		if got := save(step.title, step.rules, step.sent); got.RulesVersion != step.want {
			t.Fatalf("save %q rules %q: version %d, want %d", step.title, step.rules, got.RulesVersion, step.want)
		}
	}
}

func TestOnlyTheStreamerOrAnAdminSaves(t *testing.T) {
	ct := newChannelTest(t)
	info := Info{Stream: Stream{Title: "Mine"}}
	for _, tc := range []struct {
		user, channel string
		status        int
	}{
		{"", "alice_1", http.StatusUnauthorized},
		{"bob_2", "alice_1", http.StatusForbidden},
		{"viewer_3", "alice_1", http.StatusForbidden},
		// A viewer has no channel to save.
		{"viewer_3", "viewer_3", http.StatusNotFound},
		{"Alice_1", "nobody", http.StatusNotFound},
		{"Alice_1", "Alice_1", http.StatusNotFound},
	} {
		if w := ct.do("PUT", "/api/channels/"+tc.channel+"/info", tc.user, info); w.Code != tc.status {
			t.Errorf("%s on %s: %d %s, want %d", tc.user, tc.channel, w.Code, w.Body, tc.status)
		}
	}
	if got := ct.get("alice_1"); got.Title != "" {
		t.Fatalf("saved by someone else: %+v", got)
	}
	for _, channel := range []string{"viewer_3", "nobody", "a%20b"} {
		if w := ct.do("GET", "/api/channels/"+channel+"/info", "", nil); w.Code != http.StatusNotFound {
			t.Errorf("get %s: %d", channel, w.Code)
		}
	}

	// A broken rule names its field; other bodies are refused too.
	w := ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", Info{Stream: Stream{Language: "English"}})
	if w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), "language: a two- or three-letter") {
		t.Fatalf("bad language: %d %s", w.Code, w.Body)
	}
	r := httptest.NewRequest("PUT", "/api/channels/alice_1/info", strings.NewReader(`{}`))
	r.Header.Set("X-Test-User", ct.users["Alice_1"])
	rec := httptest.NewRecorder()
	ct.mux.ServeHTTP(rec, r)
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Fatalf("without JSON type: %d", rec.Code)
	}
	r = httptest.NewRequest("PUT", "/api/channels/alice_1/info", strings.NewReader(`{"about":"`+strings.Repeat("a", maxBody)+`"}`))
	r.Header.Set("X-Test-User", ct.users["Alice_1"])
	r.Header.Set("Content-Type", "application/json")
	rec = httptest.NewRecorder()
	ct.mux.ServeHTTP(rec, r)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("too large: %d", rec.Code)
	}

	// Another site's page cannot save.
	r = httptest.NewRequest("PUT", "/api/channels/alice_1/info", strings.NewReader(`{}`))
	r.Header.Set("X-Test-User", ct.users["Alice_1"])
	r.Header.Set("Content-Type", "application/json")
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	rec = httptest.NewRecorder()
	ct.mux.ServeHTTP(rec, r)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site: %d", rec.Code)
	}

	// Saves are limited per user.
	ct.h.limit = ratelimit.New(time.Hour, 1)
	now := time.Now()
	ct.h.now = func() time.Time { return now }
	if w := ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", info); w.Code != http.StatusOK {
		t.Fatalf("first save: %d", w.Code)
	}
	if w := ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", info); w.Code != http.StatusTooManyRequests {
		t.Fatalf("second save: %d", w.Code)
	} else if got := w.Header().Get("Retry-After"); got != "3600" {
		t.Errorf("Retry-After = %q, want 3600", got)
	}
}

func TestFollowersWithoutChannelInfo(t *testing.T) {
	ct := newChannelTest(t)
	if _, err := ct.pool.Exec(t.Context(), "INSERT INTO follows VALUES ($1, $2), ($3, $2), ($1, $3)",
		ct.users["viewer_3"], ct.users["Alice_1"], ct.users["bob_2"]); err != nil {
		t.Fatal(err)
	}
	w := ct.do("GET", "/api/channels/alice_1/info", "", nil)
	var reply struct{ Followers int }
	if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil || reply.Followers != 2 {
		t.Fatalf("expected two followers, got %d %s", w.Code, w.Body)
	}
}

func TestMetadataEvents(t *testing.T) {
	ct := newChannelTest(t)
	var got []string
	ct.h.Publish = func(owner, kind, value string) {
		if owner != ct.users["Alice_1"] {
			t.Fatal("wrong channel")
		}
		got = append(got, kind+"="+value)
	}
	for _, title := range []string{"Hi", "Hi", ""} {
		w := ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", Info{Stream: Stream{Title: title, Category: "Chess"}})
		if w.Code != 200 {
			t.Fatal(w.Code)
		}
	}
	if !reflect.DeepEqual(got, []string{"title=Hi", "category=Chess", "title="}) {
		t.Fatal(got)
	}
}
