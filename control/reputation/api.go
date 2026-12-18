package reputation

import (
	"context"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// Routes registers the private, exact-name account review. SessionUser reads
// the current site role from Postgres on each request, including corrections.
func Routes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error),
	enabled bool, active func(context.Context, string, time.Time) ([]chat.ActiveBan, error)) {
	handle := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		actor, err := user(r)
		switch {
		case err != nil:
			w.WriteHeader(500)
			return
		case actor == nil:
			w.WriteHeader(401)
			return
		case actor.Role != auth.Admin:
			w.WriteHeader(403)
			return
		case !enabled:
			w.WriteHeader(404)
			return
		}
		if r.Method == "HEAD" {
			w.WriteHeader(204)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		var id string
		err = db.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=lower($1)", r.PathValue("name")).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			w.WriteHeader(404)
			return
		}
		if err != nil {
			w.WriteHeader(500)
			return
		}
		now := time.Now()
		bans, err := active(ctx, id, now.Add(-lifetime))
		if err != nil {
			w.WriteHeader(503)
			return
		}
		action, source := "read", ""
		if r.Method == "POST" {
			var change struct{ Source, Action string }
			media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if media != "application/json" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&change) != nil ||
				(change.Action != "confirm" && change.Action != "exclude") {
				w.WriteHeader(400)
				return
			}
			action, source = change.Action, change.Source
			if actor.ID == id || !eligible(now, bans, source, action, actor.ID) {
				w.WriteHeader(409)
				return
			}
		}
		// Check the role again after the broker call, in the same statement
		// that records access. Never send a result if the audit write fails.
		var admin bool
		err = db.QueryRow(ctx, `WITH actor AS (
            SELECT id FROM users WHERE id=$1 AND role='admin'
        ), logged AS (
            INSERT INTO reputation_audit(account_id,admin_id,action,source)
            SELECT $2,id,$3,NULLIF($4,'') FROM actor ON CONFLICT DO NOTHING
        ) SELECT EXISTS(SELECT FROM actor)`, actor.ID, id, action, source).Scan(&admin)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if !admin {
			w.WriteHeader(403)
			return
		}
		if action != "read" {
			w.WriteHeader(204)
			return
		}
		decisions, err := loadDecisions(ctx, db, id)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		result := calculate(now, bans, decisions, actor.ID)
		result.ReadOnly = actor.ID == id
		_ = response.WriteJSON(w, 200, result)
	})
	mux.Handle("HEAD /api/admin/reputation", handle)
	mux.Handle("GET /api/admin/reputation/{name}", handle)
	mux.Handle("POST /api/admin/reputation/{name}", http.NewCrossOriginProtection().Handler(handle))
}

func eligible(now time.Time, bans []chat.ActiveBan, source, action, actor string) bool {
	for _, ban := range bans {
		if ban.Source == source && !ban.At.After(now) && now.Sub(ban.At) < lifetime {
			return action == "exclude" || actor != ban.ModeratorID
		}
	}
	return false
}

func loadDecisions(ctx context.Context, db *pgxpool.Pool, id string) (map[string]string, error) {
	rows, err := db.Query(ctx, `SELECT source,
        CASE WHEN bool_or(action='exclude') THEN 'exclude' ELSE 'confirm' END
        FROM reputation_audit WHERE account_id=$1 AND source IS NOT NULL GROUP BY source`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	decisions := map[string]string{}
	for rows.Next() {
		var source, decision string
		if err := rows.Scan(&source, &decision); err != nil {
			return nil, err
		}
		decisions[source] = decision
	}
	return decisions, rows.Err()
}
