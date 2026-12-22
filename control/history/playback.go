package history

import (
	"context"
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
	"github.com/subculture-collective/zaal/control/qoe"
)

// latestStreams is how many of a channel's latest streams the desk shows.
const latestStreams = 10

type stream struct {
	id        int64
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
	mux.HandleFunc("GET /api/channel/playback", owned(db, user, func(ctx context.Context, broadcast string) (any, error) {
		streams, err := latest(ctx, db, broadcast)
		if err != nil {
			return nil, err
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
			p, err := qoe.Measure(ctx, db, broadcast, s.StartedAt, to)
			if err != nil {
				return nil, err
			}
			streams[i].Playback = &p
		}
		return map[string]any{"streams": streams}, nil
	}))
	// GET /api/channel/sources: where the latest streams' viewers came from.
	mux.HandleFunc("GET /api/channel/sources", owned(db, user, func(ctx context.Context, broadcast string) (any, error) {
		return sources(ctx, db, broadcast)
	}))
}

// owner is the signed-in channel owner asking, or nil once the refusal is
// written. Every read of a channel's history starts here.
func owner(w http.ResponseWriter, r *http.Request, user func(*http.Request) (*auth.User, error)) *auth.User {
	w.Header().Set("Cache-Control", "private, no-store")
	u, err := user(r)
	switch {
	case err != nil:
		readError(w, http.StatusServiceUnavailable, "could not check account")
	case u == nil:
		readError(w, http.StatusUnauthorized, "sign in first")
	case u.Role != auth.Streamer && u.Role != auth.Admin:
		readError(w, http.StatusForbidden, "only a channel owner has streams")
	default:
		return u
	}
	return nil
}

// owned answers a signed-in channel owner with what read finds about their own
// broadcast.
func owned(db *pgxpool.Pool, user func(*http.Request) (*auth.User, error),
	read func(ctx context.Context, broadcast string) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u := owner(w, r, user)
		if u == nil {
			return
		}
		body, err := read(r.Context(), auth.Broadcast(u.Name))
		if err != nil {
			log.Printf("history: %s: %v", r.URL.Path, err)
			readError(w, http.StatusServiceUnavailable, "these figures are unavailable; try again")
			return
		}
		_ = response.WriteJSON(w, http.StatusOK, body)
	}
}

// latest is the channel's latest streams, newest first.
func latest(ctx context.Context, db *pgxpool.Pool, broadcast string) ([]stream, error) {
	rows, err := db.Query(ctx, `SELECT id, title, started_at, ended_at FROM broadcast_sessions
		WHERE broadcast = $1 ORDER BY started_at DESC LIMIT $2`, broadcast, latestStreams)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (s stream, err error) {
		err = row.Scan(&s.id, &s.Title, &s.StartedAt, &s.EndedAt)
		return s, err
	})
}
