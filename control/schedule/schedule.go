package schedule

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type handler struct {
	db   *pgxpool.Pool
	user func(*http.Request) (*auth.User, error)
}

// Routes exposes the public calendar, owner controls and follower opt-in.
// Only chatd uses the private claim endpoint.
func Routes(public, internal *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) {
	h := handler{db, user}
	guard := http.NewCrossOriginProtection()
	public.HandleFunc("GET /api/channels/{channel}/schedule", h.serve)
	for _, route := range []string{"POST /api/channels/{channel}/schedule", "DELETE /api/channels/{channel}/schedule/{id}", "PUT /api/channels/{channel}/reminders", "DELETE /api/channels/{channel}/reminders"} {
		public.Handle(route, guard.Handler(http.HandlerFunc(h.serve)))
	}
	internal.HandleFunc("POST /internal/schedule/claim", h.claim)
}

type entry struct {
	ID     string    `json:"id"`
	Starts time.Time `json:"starts_at"`
}

func (h handler) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx := r.Context()
	var owner string
	err := h.db.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=lower($1) AND role IN ('streamer','admin')", r.PathValue("channel")).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		w.WriteHeader(500)
		return
	}
	user, err := h.user(r)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	if r.Method == http.MethodGet {
		rows, err := h.db.Query(ctx, "SELECT id, starts_at FROM scheduled_streams WHERE channel_id=$1 AND starts_at>now() ORDER BY starts_at", owner)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[entry])
		if err != nil {
			w.WriteHeader(500)
			return
		}
		var enabled bool
		if user != nil {
			err = h.db.QueryRow(ctx, "SELECT EXISTS(SELECT FROM schedule_reminders WHERE follower_id=$1 AND channel_id=$2)", user.ID, owner).Scan(&enabled)
			if err != nil {
				w.WriteHeader(500)
				return
			}
		}
		_ = response.WriteJSON(w, 200, map[string]any{"streams": items, "enabled": enabled})
		return
	}
	if user == nil {
		w.WriteHeader(401)
		return
	}
	switch {
	case r.Pattern == "PUT /api/channels/{channel}/reminders":
		result, e := h.db.Exec(ctx, `INSERT INTO schedule_reminders
   SELECT follower_id, channel_id FROM follows WHERE follower_id=$1 AND channel_id=$2
   ON CONFLICT (follower_id,channel_id) DO UPDATE SET follower_id=excluded.follower_id`, user.ID, owner)
		err = e
		if err == nil && result.RowsAffected() == 0 {
			w.WriteHeader(403)
			return
		}
	case r.Pattern == "DELETE /api/channels/{channel}/reminders":
		_, err = h.db.Exec(ctx, "DELETE FROM schedule_reminders WHERE follower_id=$1 AND channel_id=$2", user.ID, owner)
	case user.ID != owner:
		w.WriteHeader(403)
		return
	case r.Method == http.MethodPost:
		var in entry
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&in) != nil || !in.Starts.After(time.Now()) {
			w.WriteHeader(400)
			return
		}
		result, e := h.db.Exec(ctx, `INSERT INTO scheduled_streams(channel_id,starts_at)
   SELECT $1,$2 WHERE (SELECT count(*) FROM scheduled_streams
   WHERE channel_id=$1 AND starts_at>now())<50 ON CONFLICT DO NOTHING`, owner, in.Starts)
		err = e
		if err == nil && result.RowsAffected() == 0 {
			w.WriteHeader(409)
			return
		}
	default:
		id, e := uuid.Parse(r.PathValue("id"))
		if e != nil {
			w.WriteHeader(400)
			return
		}
		_, err = h.db.Exec(ctx, "DELETE FROM scheduled_streams WHERE channel_id=$1 AND id=$2", owner, id)
	}
	if err != nil {
		w.WriteHeader(500)
		return
	}
	w.WriteHeader(204)
}

// Reserve a single post before sending, even when multiple chatd instances poll.
func (h handler) claim(w http.ResponseWriter, r *http.Request) {
	var name, id string
	err := h.db.QueryRow(r.Context(), `WITH due AS (
 SELECT s.id,u.name FROM scheduled_streams s JOIN users u ON u.id=s.channel_id
 WHERE NOT announced AND starts_at>now() AND starts_at<=now()+interval '10 minutes'
 AND u.role IN ('streamer','admin')
 ORDER BY starts_at LIMIT 1 FOR UPDATE OF s SKIP LOCKED)
 UPDATE scheduled_streams s SET announced=true FROM due WHERE s.id=due.id RETURNING due.name,s.id`).Scan(&name, &id)
	if errors.Is(err, pgx.ErrNoRows) {
		w.WriteHeader(204)
		return
	}
	if err != nil {
		w.WriteHeader(500)
		return
	}
	_ = response.WriteJSON(w, 200, map[string]string{"broadcast": auth.Broadcast(name), "id": id})
}
