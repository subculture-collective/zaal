package points

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

var testDB = pgtest.NewTemplate(auth.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { testDB.Run(m) }

func TestLedger(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	user := func(name string, role auth.Role) *auth.User {
		u := &auth.User{Name: name, Role: role}
		check(db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, role, name+"@example.com").Scan(&u.ID))
		return u
	}
	owner := user("Owner", auth.Streamer)
	other := user("Other", auth.Streamer)
	viewer := user("Viewer", auth.Viewer)
	apply := func(channel, key string, n int64) error {
		return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return Apply(ctx, tx, channel, viewer.ID, key, "test", n) })
	}
	balance := func(want int64) {
		t.Helper()
		got, err := Balance(ctx, db, owner.ID, viewer.ID)
		if err != nil || got != want {
			t.Fatalf("got %d, %v, want %d", got, err, want)
		}
	}
	check(apply(owner.ID, "seed", 100))
	check(apply(owner.ID, "seed", 100))
	balance(100)
	if !errors.Is(apply(other.ID, "spend", -1), ErrInsufficient) {
		t.Fatal("spent another channel's points")
	}
	results := make(chan error, 2)
	for _, k := range []string{"one", "two"} {
		go func() { results <- apply(owner.ID, k, -80) }()
	}
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	if a != nil || !errors.Is(b, ErrInsufficient) {
		t.Fatalf("concurrent spends: %v, %v", a, b)
	}
	balance(20)
	muxBalance := http.NewServeMux()
	Routes(muxBalance, db, func(*http.Request) (*auth.User, error) { return viewer, nil })
	read := func(want string) {
		t.Helper()
		w := httptest.NewRecorder()
		muxBalance.ServeHTTP(w, httptest.NewRequest("GET", "/api/channels/owner/points?user=Other", nil))
		if w.Code != 200 || strings.TrimSpace(w.Body.String()) != want || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("points: %d %s", w.Code, w.Body)
		}
	}
	read(`{"balance":20}`)
	check(apply(owner.ID, "last", -20))
	check(apply(owner.ID, "last", -20))
	balance(0)
	read(`{"balance":0}`)
	for _, q := range []string{"UPDATE point_ledger SET amount=0", "DELETE FROM point_ledger"} {
		if _, err := db.Exec(ctx, q); err == nil {
			t.Fatalf("allowed %s", q)
		}
	}
	mux := http.NewServeMux()
	actor := viewer
	Routes(mux, db, func(*http.Request) (*auth.User, error) { return actor, nil })
	call := func(method, body string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/me/points", strings.NewReader(body)))
		if w.Code != want {
			t.Fatalf("got %d %s", w.Code, w.Body)
		}
		return w.Body.String()
	}
	call("GET", "", 403)
	actor = owner
	if got := call("GET", "", 200); !strings.Contains(got, `"follow_bonus":300,"first_chat":10,"watch_award":10,"hourly_cap":200`) {
		t.Fatal(got)
	}
	call("PUT", `{"follow_bonus":-1}`, 400)
	call("PUT", `{"follow_bonus":55,"first_chat":8,"watch_award":5,"hourly_cap":60}`, 200)
	check(pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return Follow(ctx, tx, owner.ID, viewer.ID) }))
	balance(55)
	now := time.Now()
	live := func(context.Context) ([]directory.Channel, error) {
		return []directory.Channel{{Name: "Owner", Broadcast: "owner.hang", StartedAt: now}}, nil
	}
	track := TrackStreams(db, func(string, string, string) {})
	track(owner.ID, "live", "owner.hang")
	m := chat.Message{Channel: "chat:owner.hang", UserID: viewer.ID, ReceivedAtMS: now.UnixMilli(), Pending: true}
	check(firstChat(ctx, db, live, m))
	balance(55)
	m.Pending = false
	check(firstChat(ctx, db, live, m))
	track(owner.ID, "live", "owner.hang")
	check(firstChat(ctx, db, live, m))
	balance(63)
	track(owner.ID, "offline", "owner.hang")
	track(owner.ID, "live", "owner.hang")
	check(firstChat(ctx, db, live, m))
	balance(71)
	_, err := db.Exec(ctx, "DELETE FROM users WHERE id=$1", owner.ID)
	check(err)
	balance(0)
}
