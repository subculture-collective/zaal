package livestats

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/follow"
	"github.com/subculture-collective/zaal/control/history"
	"github.com/subculture-collective/zaal/control/ingest"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/vod"
)

var statsDB = pgtest.NewTemplate(auth.Migrate, vod.Migrate, follow.Migrate, history.Migrate)

func TestMain(m *testing.M) { statsDB.Run(m) }

func TestStats(t *testing.T) {
	pool := statsDB.Pool(t)
	now := time.Date(2026, 12, 5, 21, 0, 0, 0, time.UTC)
	user := func(name string) string {
		var id string
		if err := pool.QueryRow(t.Context(), `INSERT INTO users (email, name, role, password_hash, email_verified_at)
			VALUES ($1 || '@example.test', $1, 'streamer', '', now()) RETURNING id`, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	alice, bob := user("Alice"), user("Bob")
	exec := func(query string, args ...any) {
		if _, err := pool.Exec(t.Context(), query, args...); err != nil {
			t.Fatal(err)
		}
	}
	for i, follow := range []struct {
		channel string
		ago     time.Duration
	}{{alice, time.Minute}, {alice, 9 * time.Minute}, {alice, time.Hour}, {bob, time.Minute}} {
		exec("INSERT INTO follows (follower_id, channel_id, created_at) VALUES ($1, $2, $3)",
			user("viewer"+string(rune('a'+i))), follow.channel, now.Add(-follow.ago))
	}

	signedIn := &auth.User{ID: alice, Name: "Alice", Role: auth.Streamer}
	channels := []directory.Channel{
		{Broadcast: "bob.hang", Viewers: 90, StartedAt: now.Add(-time.Hour)},
		{Broadcast: "alice.hang", Viewers: 4, StartedAt: now.Add(-5 * time.Minute)},
	}
	var liveErr error
	h := Handler{
		DB:      pool,
		User:    func(*http.Request) (*auth.User, error) { return signedIn, nil },
		Live:    func(context.Context) ([]directory.Channel, error) { return channels, liveErr },
		Bitrate: func(broadcast string) ingest.Bitrate { return ingest.Bitrate{State: broadcast, Kbps: 4500} },
		now:     func() time.Time { return now },
	}
	mux := http.NewServeMux()
	h.Routes(mux)
	get := func(status int, body string) {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/api/channel/stats", nil))
		if got := strings.TrimSpace(w.Body.String()); w.Code != status || got != body {
			t.Errorf("got %d %s, want %d %s", w.Code, got, status, body)
		}
	}

	// Too new to be stored: the directory's start, five minutes ago.
	get(200, `{"live":true,"seconds":300,"viewers":4,"follows":1,"ingest":{"state":"alice.hang","kbps":4500}}`)
	// The stored session began ten minutes ago, before a restart of controld. An ended one does not count.
	exec(`INSERT INTO broadcast_sessions (broadcast, started_at, seen_at, ended_at, title, category)
		VALUES ('alice.hang', $1, $1, $1, '', ''), ('alice.hang', $2, $2, NULL, '', '')`,
		now.Add(-2*time.Hour), now.Add(-10*time.Minute))
	get(200, `{"live":true,"seconds":600,"viewers":4,"follows":2,"ingest":{"state":"alice.hang","kbps":4500}}`)

	channels = channels[:1]
	get(200, `{"live":false}`)
	liveErr = errors.New("relay down")
	get(503, `{"error":"Live stats are unavailable."}`)
	signedIn.Role = auth.Viewer
	get(403, `{"error":"Only a streamer has live stats."}`)
	signedIn = nil
	get(401, `{"error":"Sign in first."}`)
}
