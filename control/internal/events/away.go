package events

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// awayTypes is what the bell's My channel tab lists: what others did.
var awayTypes = []string{"follow", "raid.in", "redemption", "appeal"}

// countLimit ends the unread count; the bell shows anything past 99 as "99+".
const countLimit = 100

// awayRoutes adds what happened on the signed-in streamer's channel and how much
// of it they have not looked at.
func awayRoutes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) {
	mux.HandleFunc("GET /api/channel/events/away", func(w http.ResponseWriter, r *http.Request) {
		u := channelOwner(w, r, user)
		if u == nil {
			return
		}
		var seen time.Time
		err := db.QueryRow(r.Context(), "SELECT seen FROM channel_events_seen WHERE user_id = $1", u.ID).Scan(&seen)
		if errors.Is(err, pgx.ErrNoRows) {
			// Never looked: everything kept is new.
			seen, err = time.UnixMicro(0), nil
		}
		var list []Event
		if err == nil {
			list, err = read(r.Context(), db, u.ID, nil, awayTypes)
		}
		var unread int
		if err == nil {
			err = db.QueryRow(r.Context(), `SELECT count(*) FROM (SELECT FROM channel_events
				WHERE channel_id = $1 AND type = ANY($2) AND at > $3 LIMIT $4) unread`,
				u.ID, awayTypes, seen, countLimit).Scan(&unread)
		}
		if err != nil {
			failed(w, err)
			return
		}
		_ = response.WriteJSON(w, http.StatusOK, map[string]any{"events": list, "seen": seen.UnixMicro(), "unread": unread})
	})
	// Marking changes what other devices show, so it refuses requests from other sites.
	protect := http.NewCrossOriginProtection()
	mux.Handle("PUT /api/channel/events/seen", protect.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := channelOwner(w, r, user)
		if u == nil {
			return
		}
		var in struct {
			At int64 `json:"at"`
		}
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&in) != nil || in.At <= 0 {
			_ = response.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "at is the at of an event"})
			return
		}
		// The mark only moves forward, whichever device is behind, and never past
		// now, which would hide what has yet to happen.
		if _, err := db.Exec(r.Context(), `INSERT INTO channel_events_seen(user_id, seen) VALUES($1, least($2, now()))
			ON CONFLICT(user_id) DO UPDATE SET seen = greatest(channel_events_seen.seen, excluded.seen)`,
			u.ID, time.UnixMicro(in.At)); err != nil {
			log.Printf("channel events seen: %v", err)
			_ = response.WriteJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not mark events as read"})
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})))
}
