package report

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/vod"
)

type reportTest struct {
	t     *testing.T
	h     *Handler
	mux   *http.ServeMux
	pool  *pgxpool.Pool
	users map[string]string
}

func newReportTest(t *testing.T) *reportTest {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := uint32(l.Addr().(*net.TCPAddr).Port)
	_ = l.Close()
	pg, err := pgtest.Start(port, "")
	if err != nil {
		t.Fatalf("%v (the first run downloads Postgres from Maven Central)", err)
	}
	t.Cleanup(func() { _ = pg.Stop() })
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, pg.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := auth.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	// Twice: the second run finds nothing to do.
	for range 2 {
		if err := Migrate(ctx, pool); err != nil {
			t.Fatal(err)
		}
	}
	// Clips are reportable, and a reported one is hidden.
	if err := vod.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	rt := &reportTest{t: t, pool: pool, users: map[string]string{}}
	for name, role := range map[string]auth.Role{"Alice_1": auth.Streamer, "viewer_3": auth.Viewer, "other_4": auth.Viewer, "mod_5": auth.Moderator} {
		var id string
		if err := pool.QueryRow(ctx, "INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, 'x', $3) RETURNING id",
			name+"@example.com", name, role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		rt.users[name] = id
	}
	rt.h = New(pool, func(r *http.Request) (*auth.User, error) {
		id := r.Header.Get("X-Test-User")
		if id == "" {
			return nil, nil
		}
		u := &auth.User{ID: id}
		err := pool.QueryRow(r.Context(), "SELECT name, role FROM users WHERE id = $1", id).Scan(&u.Name, &u.Role)
		return u, err
	})
	rt.mux = http.NewServeMux()
	rt.h.Routes(rt.mux)
	return rt
}

func (rt *reportTest) do(method, user string, body any) *httptest.ResponseRecorder {
	rt.t.Helper()
	data, _ := json.Marshal(body)
	req := httptest.NewRequest(method, "/api/reports", bytes.NewReader(data))
	req.Header.Set("Content-Type", "application/json")
	if user != "" {
		req.Header.Set("X-Test-User", rt.users[user])
	}
	w := httptest.NewRecorder()
	rt.mux.ServeHTTP(w, req)
	return w
}

func TestReportsAreStoredForModerators(t *testing.T) {
	rt := newReportTest(t)
	body := request{TargetType: "channel", TargetID: "ALICE_1", Reason: "spam", Note: " buying followers "}
	if w := rt.do("POST", "", body); w.Code != http.StatusUnauthorized {
		t.Fatalf("signed out: %d", w.Code)
	}
	w := rt.do("POST", "viewer_3", body)
	if w.Code != http.StatusAccepted || strings.Contains(w.Body.String(), "open") {
		t.Fatalf("report: %d %s", w.Code, w.Body)
	}
	// The same report again gets the same answer and adds no row.
	if w := rt.do("POST", "viewer_3", body); w.Code != http.StatusAccepted {
		t.Fatalf("repeat: %d", w.Code)
	}
	past := request{TargetType: "broadcast", TargetID: "alice_1.hang/20260101T120000Z", Reason: "other"}
	if w := rt.do("POST", "other_4", past); w.Code != http.StatusAccepted {
		t.Fatalf("broadcast: %d %s", w.Code, w.Body)
	}

	if w := rt.do("GET", "viewer_3", nil); w.Code != http.StatusForbidden {
		t.Fatalf("viewer list: %d", w.Code)
	}
	if w := rt.do("GET", "", nil); w.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous list: %d", w.Code)
	}
	w = rt.do("GET", "mod_5", nil)
	var got struct{ Reports []Report }
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK {
		t.Fatalf("list: %d %s %v", w.Code, w.Body, err)
	}
	if len(got.Reports) != 2 {
		t.Fatalf("reports = %+v", got.Reports)
	}
	newest, oldest := got.Reports[0], got.Reports[1]
	if newest.Reporter != "other_4" || newest.TargetType != "broadcast" || newest.Reason != "other" {
		t.Errorf("newest = %+v", newest)
	}
	if oldest.Reporter != "viewer_3" || oldest.TargetID != "alice_1" || oldest.Note != "buying followers" || oldest.CreatedAt.IsZero() {
		t.Errorf("oldest = %+v", oldest)
	}
}

func TestRefusesBadReports(t *testing.T) {
	rt := newReportTest(t)
	for name, tc := range map[string]struct {
		body   request
		status int
	}{
		"unknown reason":       {request{TargetType: "channel", TargetID: "alice_1", Reason: "boring"}, 400},
		"no reason":            {request{TargetType: "channel", TargetID: "alice_1", Reason: ""}, 400},
		"long note":            {request{TargetType: "channel", TargetID: "alice_1", Reason: "spam", Note: strings.Repeat("x", MaxNote+1)}, 400},
		"unknown type":         {request{TargetType: "video", TargetID: "abcdefghijkl", Reason: "spam"}, 400},
		"no such clip":         {request{TargetType: "clip", TargetID: "abcdefghijkl", Reason: "spam"}, 404},
		"bad clip id":          {request{TargetType: "clip", TargetID: "../x", Reason: "spam"}, 404},
		"no such channel":      {request{TargetType: "channel", TargetID: "nobody", Reason: "spam"}, 404},
		"a viewer, no channel": {request{TargetType: "channel", TargetID: "viewer_3", Reason: "spam"}, 404},
		"bad broadcast":        {request{TargetType: "broadcast", TargetID: "alice_1.hang/latest", Reason: "spam"}, 400},
		"path in broadcast":    {request{TargetType: "broadcast", TargetID: "../x/20260101T120000Z", Reason: "spam"}, 400},
	} {
		if w := rt.do("POST", "viewer_3", tc.body); w.Code != tc.status {
			t.Errorf("%s: %d %s, want %d", name, w.Code, w.Body, tc.status)
		}
	}
}

func TestLimitsReportsPerUser(t *testing.T) {
	rt := newReportTest(t)
	now := time.Now()
	rt.h.now = func() time.Time { return now }
	for i := range 5 {
		body := request{TargetType: "broadcast", TargetID: "alice_1.hang/2026010" + string(rune('1'+i)) + "T120000Z", Reason: "spam"}
		if w := rt.do("POST", "viewer_3", body); w.Code != http.StatusAccepted {
			t.Fatalf("report %d: %d", i, w.Code)
		}
	}
	body := request{TargetType: "channel", TargetID: "alice_1", Reason: "spam"}
	now = now.Add(500 * time.Millisecond)
	if w := rt.do("POST", "viewer_3", body); w.Code != http.StatusTooManyRequests {
		t.Fatalf("sixth: %d", w.Code)
	} else if got := w.Header().Get("Retry-After"); got != "120" {
		t.Errorf("Retry-After = %q, want 120", got)
	}
	// Another user is not held back, and the first is let in again later.
	if w := rt.do("POST", "other_4", body); w.Code != http.StatusAccepted {
		t.Fatalf("other user: %d", w.Code)
	}
	now = now.Add(2 * time.Minute)
	if w := rt.do("POST", "viewer_3", body); w.Code != http.StatusAccepted {
		t.Fatalf("after waiting: %d", w.Code)
	}
}

func TestEnoughReportsHideAClip(t *testing.T) {
	rt := newReportTest(t)
	ctx := context.Background()
	const id = "abcdefghijkl"
	if _, err := rt.pool.Exec(ctx, `INSERT INTO clips (id, user_id, broadcast, recording, duration_ms, renditions)
		VALUES ($1, $2, 'alice_1.hang', '20260101T120000Z', 5000, '[]')`, id, rt.users["viewer_3"]); err != nil {
		t.Fatal(err)
	}
	hidden := func() bool {
		var at *time.Time
		if err := rt.pool.QueryRow(ctx, "SELECT hidden_at FROM clips WHERE id = $1", id).Scan(&at); err != nil {
			t.Fatal(err)
		}
		return at != nil
	}
	body := request{TargetType: TargetClip, TargetID: id, Reason: "spam"}
	// One viewer reporting again and again counts once.
	for range 2 {
		if w := rt.do("POST", "other_4", body); w.Code != http.StatusAccepted {
			t.Fatalf("report: %d %s", w.Code, w.Body)
		}
	}
	if hidden() {
		t.Fatal("hidden by one viewer")
	}
	var last *httptest.ResponseRecorder
	for _, user := range []string{"mod_5", "Alice_1"} {
		last = rt.do("POST", user, body)
		if last.Code != http.StatusAccepted {
			t.Fatalf("report by %s: %d %s", user, last.Code, last.Body)
		}
	}
	if !hidden() {
		t.Fatalf("%d open reports did not hide the clip", HideThreshold)
	}
	// The reporter is told no more than for any report.
	if last.Body.String() != "{\"status\":\"received\"}\n" {
		t.Errorf("answer = %s", last.Body)
	}
	w := rt.do("GET", "mod_5", nil)
	var got struct{ Reports []Report }
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || len(got.Reports) != 3 || got.Reports[0].TargetType != "clip" {
		t.Fatalf("moderators' list: %s %v", w.Body, err)
	}
}

func TestChatReportsKeepWhatWasSeen(t *testing.T) {
	rt := newReportTest(t)
	sender := rt.users["other_4"]
	var recorded []string
	rt.h.RecordChat = func(_ context.Context, channel, id, name, reason string) error {
		if channel != "alice_1.hang" || id != sender || name != "other_4" {
			t.Fatal("wrong report target")
		}
		recorded = append(recorded, reason)
		return nil
	}
	sentMs := time.Now().Add(-time.Hour).UnixMilli()
	message := request{
		TargetType: TargetChatMessage, TargetID: "alice_1.hang/ABCDEFGHIJKLMNOPQRSTUVWXYZ", Reason: "harassment", Note: "again",
		Chat: &chatRequest{UserID: sender, Text: "you are all fools", SentAtMs: sentMs},
	}
	// The name is the account's, whatever the browser says, and the text is kept as sent.
	if w := rt.do("POST", "viewer_3", message); w.Code != http.StatusAccepted {
		t.Fatalf("message: %d %s", w.Code, w.Body)
	}
	user := request{TargetType: TargetChatUser, TargetID: "alice_1.hang/" + strings.ToUpper(sender), Reason: "spam"}
	if w := rt.do("POST", "viewer_3", user); w.Code != http.StatusAccepted {
		t.Fatalf("user: %d %s", w.Code, w.Body)
	}
	// A repeat adds no row.
	if w := rt.do("POST", "viewer_3", message); w.Code != http.StatusAccepted {
		t.Fatalf("repeat: %d", w.Code)
	}
	if strings.Join(recorded, ",") != "harassment,spam" {
		t.Fatal(recorded)
	}
	// The report outlives the chat: nothing here reads the chat service.
	w := rt.do("GET", "mod_5", nil)
	var got struct{ Reports []Report }
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK || len(got.Reports) != 2 {
		t.Fatalf("list: %d %s %v", w.Code, w.Body, err)
	}
	byUser, byMessage := got.Reports[0], got.Reports[1]
	if byUser.TargetType != TargetChatUser || byUser.Chat == nil || byUser.Chat.User != "other_4" ||
		byUser.Chat.UserID != sender || byUser.Chat.Channel != "alice_1.hang" || byUser.Chat.Text != "" || byUser.Chat.SentAt != nil {
		t.Errorf("user report = %+v %+v", byUser, byUser.Chat)
	}
	c := byMessage.Chat
	if byMessage.TargetType != TargetChatMessage || byMessage.Note != "again" || c == nil || c.User != "other_4" ||
		c.Text != "you are all fools" || c.SentAt == nil || c.SentAt.UnixMilli() != sentMs || c.Channel != "alice_1.hang" {
		t.Errorf("message report = %+v %+v", byMessage, c)
	}
	// Other reports carry no chat part.
	if w := rt.do("POST", "viewer_3", request{TargetType: TargetChannel, TargetID: "alice_1", Reason: "spam"}); w.Code != http.StatusAccepted {
		t.Fatalf("channel: %d", w.Code)
	}
	w = rt.do("GET", "mod_5", nil)
	if strings.Count(w.Body.String(), `"chat"`) != 2 {
		t.Errorf("list = %s", w.Body)
	}
}

func TestRefusesBadChatReports(t *testing.T) {
	rt := newReportTest(t)
	viewer, other := rt.users["viewer_3"], rt.users["other_4"]
	now := time.Now().UnixMilli()
	chat := func(user, text string, at int64) *chatRequest {
		return &chatRequest{UserID: user, Text: text, SentAtMs: at}
	}
	const msg = "alice_1.hang/ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	for name, tc := range map[string]struct {
		body   request
		status int
	}{
		"yourself, a message":      {request{TargetType: TargetChatMessage, TargetID: msg, Reason: "spam", Chat: chat(viewer, "hi", now)}, 400},
		"yourself, a chatter":      {request{TargetType: TargetChatUser, TargetID: "alice_1.hang/" + viewer, Reason: "spam"}, 400},
		"no chat part":             {request{TargetType: TargetChatMessage, TargetID: msg, Reason: "spam"}, 400},
		"no text":                  {request{TargetType: TargetChatMessage, TargetID: msg, Reason: "spam", Chat: chat(other, "", now)}, 400},
		"long text":                {request{TargetType: TargetChatMessage, TargetID: msg, Reason: "spam", Chat: chat(other, strings.Repeat("x", MaxChatText+1), now)}, 400},
		"no time":                  {request{TargetType: TargetChatMessage, TargetID: msg, Reason: "spam", Chat: chat(other, "hi", 0)}, 400},
		"sender is not an account": {request{TargetType: TargetChatMessage, TargetID: msg, Reason: "spam", Chat: chat("bob", "hi", now)}, 400},
		"no such sender":           {request{TargetType: TargetChatMessage, TargetID: msg, Reason: "spam", Chat: chat("00000000-0000-4000-8000-000000000000", "hi", now)}, 404},
		"no such chatter":          {request{TargetType: TargetChatUser, TargetID: "alice_1.hang/00000000-0000-4000-8000-000000000000", Reason: "spam"}, 404},
		"bad channel":              {request{TargetType: TargetChatMessage, TargetID: "../x/ABC", Reason: "spam", Chat: chat(other, "hi", now)}, 400},
		"no message id":            {request{TargetType: TargetChatMessage, TargetID: "alice_1.hang", Reason: "spam", Chat: chat(other, "hi", now)}, 400},
		"bad message id":           {request{TargetType: TargetChatMessage, TargetID: "alice_1.hang/a b", Reason: "spam", Chat: chat(other, "hi", now)}, 400},
	} {
		if w := rt.do("POST", "viewer_3", tc.body); w.Code != tc.status {
			t.Errorf("%s: %d %s, want %d", name, w.Code, w.Body, tc.status)
		}
	}
	// A signed-out viewer is asked to sign in.
	body := request{TargetType: TargetChatUser, TargetID: "alice_1.hang/" + other, Reason: "spam"}
	if w := rt.do("POST", "", body); w.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d", w.Code)
	}
}
