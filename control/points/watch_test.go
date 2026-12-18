package points

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/directory"
)

func account(t *testing.T, db *pgxpool.Pool, name string, role auth.Role) *auth.User {
	t.Helper()
	u := &auth.User{Name: name, Role: role}
	if err := db.QueryRow(t.Context(), "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, role, name+"@example.com").Scan(&u.ID); err != nil {
		t.Fatal(err)
	}
	return u
}

func TestWatch(t *testing.T) {
	db := testDB.Pool(t)
	ctx := t.Context()
	owner := account(t, db, "Owner", auth.Streamer)
	viewer := account(t, db, "Viewer", auth.Viewer)
	now := time.Now()
	c := directory.Channel{Name: owner.Name, Broadcast: "owner.hang", StartedAt: now}
	mux := http.NewServeMux()
	var actor *auth.User
	var live []directory.Channel
	var allowed bool
	WatchRoute(mux, db, func(*http.Request) (*auth.User, error) { return actor, nil }, func(context.Context) ([]directory.Channel, error) { return live, nil }, func(context.Context, string, string) (bool, error) { return allowed, nil })
	call := func(want int) {
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("POST", "/api/points/watch/owner.hang?played_ms=30000", nil))
		if w.Code != want {
			t.Fatal(w.Code)
		}
	}
	call(401)
	actor = viewer
	call(204)
	live = []directory.Channel{c}
	call(204)
	var rows int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM point_watch").Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("ineligible: %d %v", rows, err)
	}
	allowed = true
	call(204)
	if _, err := db.Exec(ctx, "INSERT INTO point_settings(channel_id,hourly_cap) VALUES($1,15)", owner.ID); err != nil {
		t.Fatal(err)
	}
	now = now.Add(2 * time.Minute)
	for i := 0; i <= 30; i++ {
		results := make(chan error, 2)
		for range 2 {
			go func(at time.Time) { results <- watch(ctx, db, c, viewer.ID, 30000, at) }(now)
		}
		for range 2 {
			if err := <-results; err != nil {
				t.Fatal(err)
			}
		}
		want := min(int64(i/10*10), 15)
		if got, err := Balance(ctx, db, owner.ID, viewer.ID); err != nil || got != want {
			t.Fatalf("beat %d got %d, %v want %d", i, got, err, want)
		}
		now = now.Add(30 * time.Second)
	}
}
