// Package livestats tells a streamer how the stream under way is going: how long
// it has run, who is watching, the follows it brought and what the ingest
// gateway is receiving. They are counts only, and only the caller's own.
package livestats

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/ingest"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// Handler serves GET /api/channel/stats.
type Handler struct {
	DB   *pgxpool.Pool
	User func(*http.Request) (*auth.User, error)
	// Live returns the live channels; see directory.Directory.Live.
	Live func(context.Context) ([]directory.Channel, error)
	// Bitrate is what the ingest gateway receives for a broadcast; see ingest.Meter.
	Bitrate func(broadcast string) ingest.Bitrate

	now func() time.Time
}

type stats struct {
	Live bool `json:"live"`
	// The rest is left out while the channel is not live.
	*session
}

type session struct {
	// How long the stream has run, so that the page does not depend on the browser's clock.
	Seconds int64          `json:"seconds"`
	Viewers int            `json:"viewers"`
	Follows int            `json:"follows"`
	Ingest  ingest.Bitrate `json:"ingest"`
}

// Routes adds GET /api/channel/stats, which answers for the caller's own channel.
func (h Handler) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/channel/stats", h.serve)
}

func (h Handler) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, reason string) {
		_ = response.WriteJSON(w, status, map[string]string{"error": reason})
	}
	u, err := h.User(r)
	switch {
	case err != nil:
		log.Printf("live stats: %v", err)
		fail(http.StatusInternalServerError, "Live stats are unavailable.")
		return
	case u == nil:
		fail(http.StatusUnauthorized, "Sign in first.")
		return
	case u.Role != auth.Streamer && u.Role != auth.Admin:
		fail(http.StatusForbidden, "Only a streamer has live stats.")
		return
	}
	got, err := h.read(r.Context(), u.ID, strings.ToLower(u.Name)+".hang")
	if err != nil {
		log.Printf("live stats: %v", err)
		fail(http.StatusServiceUnavailable, "Live stats are unavailable.")
		return
	}
	_ = response.WriteJSON(w, http.StatusOK, got)
}

func (h Handler) read(ctx context.Context, owner, broadcast string) (stats, error) {
	channels, err := h.Live(ctx)
	if err != nil {
		return stats{}, err
	}
	for _, c := range channels {
		if c.Broadcast != broadcast {
			continue
		}
		// The stored session's start survives a restart of this process, which the
		// directory's does not. A stream too new to be stored has only the latter.
		started := c.StartedAt
		err := h.DB.QueryRow(ctx, `SELECT started_at FROM broadcast_sessions
			WHERE broadcast = $1 AND ended_at IS NULL`, broadcast).Scan(&started)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return stats{}, err
		}
		s := &session{Viewers: c.Viewers, Ingest: h.Bitrate(broadcast)}
		now := time.Now
		if h.now != nil {
			now = h.now
		}
		s.Seconds = max(0, int64(now().Sub(started)/time.Second))
		if err := h.DB.QueryRow(ctx, `SELECT count(*) FROM follows WHERE channel_id = $1 AND created_at >= $2`,
			owner, started).Scan(&s.Follows); err != nil {
			return stats{}, err
		}
		return stats{Live: true, session: s}, nil
	}
	return stats{}, nil
}
