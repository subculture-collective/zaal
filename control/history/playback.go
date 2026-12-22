package history

import (
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
	"github.com/subculture-collective/zaal/control/qoe"
)

// playbackStreams is how many of a channel's latest streams the desk shows.
const playbackStreams = 10

type stream struct {
	Title     string     `json:"title"`
	StartedAt time.Time  `json:"started_at"`
	EndedAt   *time.Time `json:"ended_at"`
	// Expired says the players' events are, at least partly, past retention, so
	// there are no honest figures to give.
	Expired  bool          `json:"expired"`
	Playback *qoe.Playback `json:"playback"`
}

// Routes serves a signed-in streamer what the history holds about their own
// channel. retention is how long players' events are kept.
func Routes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error), retention time.Duration) {
	// GET /api/channel/playback: how playback went on the latest streams.
	mux.HandleFunc("GET /api/channel/playback", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		reply := func(status int, body any) { _ = response.WriteJSON(w, status, body) }
		fail := func(status int, message string) { reply(status, map[string]string{"error": message}) }
		u, err := user(r)
		switch {
		case err != nil:
			fail(http.StatusServiceUnavailable, "could not check account")
			return
		case u == nil:
			fail(http.StatusUnauthorized, "sign in first")
			return
		case u.Role != auth.Streamer && u.Role != auth.Admin:
			fail(http.StatusForbidden, "only a channel owner has streams")
			return
		}
		broadcast := auth.Broadcast(u.Name)
		unavailable := func(err error) {
			log.Printf("history: playback: %v", err)
			fail(http.StatusServiceUnavailable, "playback figures are unavailable; try again")
		}
		rows, err := db.Query(r.Context(), `SELECT title, started_at, ended_at FROM broadcast_sessions
			WHERE broadcast = $1 ORDER BY started_at DESC LIMIT $2`, broadcast, playbackStreams)
		if err != nil {
			unavailable(err)
			return
		}
		streams, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (s stream, err error) {
			err = row.Scan(&s.Title, &s.StartedAt, &s.EndedAt)
			return s, err
		})
		if err != nil {
			unavailable(err)
			return
		}
		now := time.Now()
		for i, s := range streams {
			if s.StartedAt.Before(now.Add(-retention)) {
				streams[i].Expired = true
				continue
			}
			// The window qoe-report -broadcast would be given for this stream.
			to := now
			if s.EndedAt != nil {
				to = *s.EndedAt
			}
			p, err := qoe.Measure(r.Context(), db, broadcast, s.StartedAt, to)
			if err != nil {
				unavailable(err)
				return
			}
			streams[i].Playback = &p
		}
		reply(http.StatusOK, map[string]any{"streams": streams})
	})
}
