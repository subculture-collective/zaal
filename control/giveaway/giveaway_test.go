package giveaway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/follow"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/points"
)

var testDB = pgtest.NewTemplate(auth.Migrate, follow.Migrate, points.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { testDB.Run(m) }

func TestLimits(t *testing.T) {
	for _, s := range []settings{
		{Prize: " ", Seconds: 15, Winners: 1}, {Prize: "x", Seconds: 14, Winners: 1}, {Prize: "x", Seconds: 3601, Winners: 1},
		{Prize: "x", Seconds: 15, Winners: 0}, {Prize: "x", Seconds: 15, Winners: 51}, {Prize: "x", Seconds: 15, Winners: 1, Cost: -1},
		{Prize: "x", Seconds: 15, Winners: 1, Keyword: "!video"},
		{Prize: "x", Seconds: 15, Winners: 1, Keyword: "!points"}, {Prize: "x", Seconds: 15, Winners: 1, Keyword: "!clip"}, {Prize: "x", Seconds: 15, Winners: 1, Keyword: "!submit"},
	} {
		if s.valid() {
			t.Fatal(s)
		}
	}
	s := settings{Prize: "x", Seconds: 3600, Winners: 50}
	if !s.valid() || s.Keyword != "!enter" {
		t.Fatal(s)
	}
}

func TestGiveaway(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(query string, args ...any) { t.Helper(); _, err := db.Exec(ctx, query, args...); check(err) }
	user := func(name string) *auth.User {
		u := &auth.User{Name: name}
		check(db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,'streamer',$2,'x') RETURNING id", name, name+"@example.com").Scan(&u.ID))
		return u
	}
	owner, a, b := user("Owner"), user("Alice"), user("Bob")
	mux := http.NewServeMux()
	actor := a
	var audits []string
	Handler{DB: db, User: func(*http.Request) (*auth.User, error) { return actor, nil }, Audit: func(_ context.Context, a chat.Action) error { audits = append(audits, a.Type); return nil }}.Routes(mux)
	call := func(method, suffix, body string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/giveaways/owner"+suffix, strings.NewReader(body)))
		if w.Code != want {
			t.Fatalf("%s %s: got %d %s want %d", method, suffix, w.Code, w.Body, want)
		}
		return w.Body.String()
	}
	const body = `{"prize":"Tickets","seconds":15,"winners":1,"days":2,"minutes":6,"cost":100}`
	call("POST", "", body, 403)
	call("GET", "/history", "", 403)
	actor = owner
	call("POST", "", body, 204)
	call("POST", "", body, 409)
	var current struct {
		ID      string
		Keyword string
	}
	check(json.Unmarshal([]byte(call("GET", "", "", 200)), &current))
	id := current.ID
	if id == "" || current.Keyword != "!enter" {
		t.Fatal(current)
	}
	path := "/" + id + "/entries"
	rerollPath := "/" + id + "/reroll"
	actor = nil
	call("POST", path, "", 401)
	actor = a
	call("POST", rerollPath, `{"round":1}`, 403)
	refuse := func(want string) {
		t.Helper()
		if got := call("POST", path, "", 409); !strings.Contains(got, want) {
			t.Fatal(got)
		}
	}
	exec("INSERT INTO follows(follower_id,channel_id) VALUES ($1,$2)", a.ID, owner.ID)
	refuse("Follow")
	exec("UPDATE follows SET created_at=now()-interval '3 days'")
	refuse("Watch")
	// A completed watch interval with no points award and a stream change.
	exec("INSERT INTO point_watch VALUES($1,$2,now(),now(),310000)", owner.ID, a.ID)
	exec("UPDATE point_watch SET watched_ms=10000")
	exec("UPDATE point_watch SET watched_ms=0,started_at=now()")
	exec("UPDATE point_watch SET watched_ms=50000")
	refuse("insufficient")
	exec("INSERT INTO point_ledger(channel_id,user_id,entry_key,reason,amount) VALUES($1,$2,'grant','test',150)", owner.ID, a.ID)
	results := make(chan error, 2)
	for range 2 {
		go func() {
			results <- pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return enter(ctx, tx, owner.ID, a.ID, id) })
		}()
	}
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	if first != nil || !strings.Contains(reason(second), "already") {
		t.Fatalf("%v %v", first, second)
	}
	balance, err := points.Balance(ctx, db, owner.ID, a.ID)
	check(err)
	if balance != 50 {
		t.Fatal(balance)
	}
	exec("INSERT INTO giveaway_entries VALUES($1,$2)", id, b.ID)
	if draw(ctx, db, owner.ID, id, 0) == nil {
		t.Fatal("drew early")
	}
	exec("UPDATE giveaways SET ends_at=now()-interval '1 second'")
	refuse("closed")
	check(due(ctx, db))
	check(due(ctx, db))
	actor = owner
	call("POST", rerollPath, `{"round":1}`, 204)
	call("POST", rerollPath, `{"round":1}`, 409)
	call("POST", rerollPath, `{"round":2}`, 409)
	var records []struct {
		Draws []struct {
			Seed  string
			Names []string
		}
	}
	check(json.Unmarshal([]byte(call("GET", "/history", "", 200)), &records))
	draws := records[0].Draws
	if len(draws) != 2 || draws[0].Seed == draws[1].Seed || draws[0].Names[0] == draws[1].Names[0] {
		t.Fatal(draws)
	}
	seed, err := hex.DecodeString(draws[1].Seed)
	check(err)
	rank := func(user string) []byte {
		uid := uuid.MustParse(user)
		h := sha256.Sum256(append(seed, uid[:]...))
		return h[:]
	}
	expected := a.Name
	if bytes.Compare(rank(a.ID), rank(b.ID)) > 0 {
		expected = b.Name
	}
	if len(seed) != 32 || draws[1].Names[0] != expected || strings.Join(audits, ",") != "giveaway,giveawayReroll" {
		t.Fatal(records, audits)
	}
	count := func(table string, want int) {
		t.Helper()
		var n int
		check(db.QueryRow(ctx, "SELECT count(*) FROM "+table).Scan(&n))
		if n != want {
			t.Fatalf("%s: %d", table, n)
		}
	}
	exec("UPDATE giveaways SET ends_at=now()-interval '29 days'")
	check(Prune(ctx, db))
	count("giveaway_entries", 2)
	exec("UPDATE giveaways SET ends_at=now()-interval '30 days'")
	check(Prune(ctx, db))
	count("giveaway_entries", 0)
	count("giveaway_draws", 2)
	count("giveaway_winners", 2)
	exec("DELETE FROM users WHERE id=$1", a.ID)
	if !strings.Contains(call("GET", "/history", "", 200), "deleted user") {
		t.Fatal("winner name retained")
	}
	exec("DELETE FROM users WHERE id=$1", owner.ID)
	count("giveaway_draws", 0)
	count("giveaway_winners", 0)
}

func TestAnnouncementRetryAndBatching(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	var owner, id string
	if err := db.QueryRow(ctx, `WITH host AS (INSERT INTO users(name,role,email,password_hash)
 VALUES('Host','streamer','host@example.com','x') RETURNING id)
 INSERT INTO giveaways(channel_id,prize,keyword,winners,days,minutes,cost,ends_at)
 SELECT id,'Tickets','!enter',50,0,0,0,now() FROM host RETURNING channel_id,id`).Scan(&owner, &id); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, `WITH entrants AS (INSERT INTO users(name,role,email,password_hash)
 SELECT 'fan'||i,'viewer','fan'||i||'@example.com','x' FROM generate_series(1,51) i RETURNING id)
 INSERT INTO giveaway_entries SELECT $1,id FROM entrants`, id); err != nil {
		t.Fatal(err)
	}
	if err := draw(ctx, db, owner, id, 0); err != nil {
		t.Fatal(err)
	}
	var posts []intake.BotReply
	retry := errors.New("rate limited")
	send := func(_ context.Context, msg intake.BotReply) error {
		posts = append(posts, msg)
		if len(posts) == 1 {
			return retry
		}
		return nil
	}
	if err := announce(ctx, db, send); !errors.Is(err, retry) {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, "UPDATE giveaway_draws SET retry_at=now()"); err != nil {
		t.Fatal(err)
	}
	for range 6 {
		if err := announce(ctx, db, send); err != nil {
			t.Fatal(err)
		}
	}
	if len(posts) != 6 || posts[0] != posts[1] || !posts[0].RetryRateLimit {
		t.Fatalf("unexpected retries: %v", posts)
	}
	names := map[string]bool{}
	for _, p := range posts[1:] {
		for _, name := range strings.Split(p.Text, "@")[1:] {
			names[strings.TrimSuffix(name, ", ")] = true
		}
	}
	if len(names) != 50 {
		t.Fatalf("announced %d winners", len(names))
	}
}
