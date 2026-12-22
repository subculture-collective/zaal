package history

import (
	"context"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// listed is the most finished broadcasts one list holds.
const listed = 100

// Stream is one finished broadcast and its totals. A figure nothing is known
// about is null, never zero.
type Stream struct {
	ID        int64     `json:"id"`
	StartedAt time.Time `json:"started_at"`
	EndedAt   time.Time `json:"ended_at"`
	Title     string    `json:"title"`
	Category  string    `json:"category"`
	// Empty when the broadcast was not recorded.
	Recording string `json:"recording"`
	// Minutes is how many minutes were sampled.
	Minutes        int      `json:"minutes"`
	AverageViewers *float64 `json:"average_viewers"`
	PeakViewers    *int     `json:"peak_viewers"`
	ChatMessages   *int     `json:"chat_messages"`
	Follows        *int     `json:"follows"`
	Clips          *int     `json:"clips"`
	// Counting is set while some minutes still wait for their chat messages,
	// follows and clips, which are null until then.
	Counting bool `json:"counting"`
}

// Minute is what happened in one minute of a broadcast.
type Minute struct {
	At           time.Time `json:"at"`
	Viewers      int       `json:"viewers"`
	ChatMessages *int      `json:"chat_messages"`
	Follows      *int      `json:"follows"`
	Clips        *int      `json:"clips"`
}

// selectStreams reads finished broadcasts with their totals. Its columns are
// Stream's fields in order.
const selectStreams = `SELECT s.id, s.started_at, s.ended_at, s.title, s.category, coalesce(s.recording, ''),
	count(m.minute), avg(m.viewers)::float8, max(m.viewers),
	CASE WHEN bool_and(m.follows IS NOT NULL) THEN sum(m.chat_messages) END,
	CASE WHEN bool_and(m.follows IS NOT NULL) THEN sum(m.follows) END,
	CASE WHEN bool_and(m.follows IS NOT NULL) THEN sum(m.clips) END,
	coalesce(bool_or(m.minute IS NOT NULL AND m.follows IS NULL), false)
	FROM broadcast_sessions s LEFT JOIN broadcast_minutes m ON m.session_id = s.id
	WHERE s.ended_at IS NOT NULL AND s.broadcast = $1`

func (r *Recorder) streams(ctx context.Context, where string, args ...any) ([]Stream, error) {
	rows, err := r.db.Query(ctx, selectStreams+where, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Stream])
}

// Routes adds the reads of a channel's history. Only its streamer and admins
// may read it.
func (r *Recorder) Routes(mux *http.ServeMux, user func(*http.Request) (*auth.User, error)) {
	mux.HandleFunc("GET /api/channel/streams", r.list(user))
	mux.HandleFunc("GET /api/channel/streams/{id}", r.detail(user))
}

func readError(w http.ResponseWriter, status int, reason string) {
	_ = response.WriteJSON(w, status, map[string]string{"error": reason})
}

func readFailed(w http.ResponseWriter, err error) {
	log.Printf("history: %v", err)
	readError(w, http.StatusInternalServerError, "Stream figures are unavailable.")
}

// reader returns the broadcast the request asks about, the caller's own if it
// names none, if the caller may read its history.
func reader(w http.ResponseWriter, req *http.Request, user func(*http.Request) (*auth.User, error)) (string, bool) {
	w.Header().Set("Cache-Control", "private, no-store")
	u, err := user(req)
	if err != nil {
		readFailed(w, err)
		return "", false
	}
	if u == nil {
		readError(w, http.StatusUnauthorized, "Sign in first.")
		return "", false
	}
	broadcast := req.URL.Query().Get("broadcast")
	if broadcast == "" {
		broadcast = auth.Broadcast(u.Name)
	}
	if u.Role != auth.Admin && (u.Role != auth.Streamer || auth.Broadcast(u.Name) != broadcast) {
		readError(w, http.StatusForbidden, "Only the streamer can read these figures.")
		return "", false
	}
	return broadcast, true
}

// list answers with the channel's finished broadcasts, newest first.
func (r *Recorder) list(user func(*http.Request) (*auth.User, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		broadcast, ok := reader(w, req, user)
		if !ok {
			return
		}
		streams, err := r.streams(req.Context(),
			" GROUP BY s.id ORDER BY s.started_at DESC, s.id DESC LIMIT $2", broadcast, listed)
		if err != nil {
			readFailed(w, err)
			return
		}
		_ = response.WriteJSON(w, http.StatusOK, map[string]any{"streams": streams})
	}
}

// detail answers with one finished broadcast, the one before it and its minutes.
func (r *Recorder) detail(user func(*http.Request) (*auth.User, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		broadcast, ok := reader(w, req, user)
		if !ok {
			return
		}
		ctx := req.Context()
		id, err := strconv.ParseInt(req.PathValue("id"), 10, 64)
		if err != nil {
			readError(w, http.StatusNotFound, "No such stream.")
			return
		}
		found, err := r.streams(ctx, " AND s.id = $2 GROUP BY s.id", broadcast, id)
		if err != nil {
			readFailed(w, err)
			return
		}
		if len(found) == 0 {
			readError(w, http.StatusNotFound, "No such stream.")
			return
		}
		previous, err := r.streams(ctx, ` AND (s.started_at, s.id) < ($2, $3)
			GROUP BY s.id ORDER BY s.started_at DESC, s.id DESC LIMIT 1`, broadcast, found[0].StartedAt, id)
		if err != nil {
			readFailed(w, err)
			return
		}
		minutes, err := r.minutes(ctx, id)
		if err != nil {
			readFailed(w, err)
			return
		}
		body := struct {
			Stream   Stream   `json:"stream"`
			Previous *Stream  `json:"previous"`
			Minutes  []Minute `json:"minutes"`
		}{Stream: found[0], Minutes: minutes}
		if len(previous) > 0 {
			body.Previous = &previous[0]
		}
		_ = response.WriteJSON(w, http.StatusOK, body)
	}
}

func (r *Recorder) minutes(ctx context.Context, session int64) ([]Minute, error) {
	rows, err := r.db.Query(ctx, `SELECT minute, viewers, chat_messages, follows, clips
		FROM broadcast_minutes WHERE session_id = $1 ORDER BY minute`, session)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Minute])
}
