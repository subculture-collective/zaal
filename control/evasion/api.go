package evasion

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// Routes exposes the review queue only while recording and chat are enabled.
func Routes(mux *http.ServeMux, db *pgxpool.Pool, js jetstream.JetStream, user func(*http.Request) (*auth.User, error), enabled bool) {
	if !enabled || js == nil {
		return
	}
	q := queue{db: db, js: js, since: time.Now()}
	handle := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		actor, err := user(r)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if actor == nil {
			w.WriteHeader(401)
			return
		}
		if actor.Role != auth.Admin {
			w.WriteHeader(403)
			return
		}
		var change struct{ ID, Decision string }
		if r.Method == "POST" {
			media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512))
			dec.DisallowUnknownFields()
			if media != "application/json" || dec.Decode(&change) != nil || dec.Decode(new(any)) != io.EOF ||
				len(change.ID) != 64 || (change.Decision != "dismiss" && change.Decision != "confirm") {
				w.WriteHeader(400)
				return
			}
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		open, err := q.open(ctx)
		if err != nil {
			w.WriteHeader(503)
			return
		}
		if r.Method != "POST" {
			_ = response.WriteJSON(w, 200, open)
			return
		}
		for _, item := range open {
			if change.ID != item.ID {
				continue
			}
			tag, err := q.db.Exec(ctx, `INSERT INTO evasion_decisions(channel,ban_revision,banned_id,candidate_id,reviewer_id,decision)
    SELECT $1,$2,$3,$4,id,$6 FROM users WHERE id=$5 AND role='admin' AND statement_timestamp() < $7
    ON CONFLICT DO NOTHING`, item.Channel, item.revision, item.originalID, item.candidateID, actor.ID, change.Decision, item.Expires)
			if err != nil {
				w.WriteHeader(503)
				return
			}
			if tag.RowsAffected() == 1 {
				w.WriteHeader(204)
				return
			}
			break
		}
		w.WriteHeader(409)
	})
	mux.Handle("GET /api/admin/evasion", handle)
	mux.Handle("POST /api/admin/evasion", http.NewCrossOriginProtection().Handler(handle))
}
