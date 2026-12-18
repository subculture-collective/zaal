package auth

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// CanModerate checks current roles and grants. Both IDs are users.id UUIDs.
// A channel belongs to a streamer or admin.
func CanModerate(ctx context.Context, db *pgxpool.Pool, userID, channelID string) (bool, error) {
	if userID == "" || channelID == "" {
		return false, nil
	}
	var allowed bool
	err := db.QueryRow(ctx, `SELECT EXISTS (
 SELECT FROM users u JOIN users c ON c.id=$2 AND c.role IN ('streamer','admin')
 WHERE u.id=$1 AND (u.id=c.id OR u.role IN ('moderator','admin') OR EXISTS
 (SELECT FROM channel_moderators WHERE channel_id=c.id AND user_id=u.id)))`, userID, channelID).Scan(&allowed)
	return allowed, err
}

// Only chatd calls this endpoint. The actor comes from the gateway token.
func (s *Service) moderators(w http.ResponseWriter, r *http.Request) {
	var req struct{ Channel, Actor, Action, Name string }
	if !decode(w, r, &req) {
		return
	}
	ctx := r.Context()
	var owner string
	err := s.db.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", req.Channel).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		owner = ""
	} else if err != nil {
		s.internal(w, "find channel", err)
		return
	}
	allowed, err := CanModerate(ctx, s.db, req.Actor, owner)
	if err != nil {
		s.internal(w, "check moderator", err)
		return
	}
	if req.Action == "check" {
		writeJSON(w, 200, map[string]bool{"allowed": allowed})
		return
	}
	if !allowed || req.Actor != owner {
		writeError(w, 403, "channel owner required")
		return
	}
	var id, name string
	switch req.Action {
	case "list":
	case "grant", "remove":
		err = s.db.QueryRow(ctx, "SELECT id,name FROM users WHERE lower(name)=lower($1) AND id<>$2", req.Name, owner).Scan(&id, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 400, "choose another account by name")
			return
		}
		if err != nil {
			s.internal(w, "find moderator", err)
			return
		}
		query := "INSERT INTO channel_moderators VALUES ($1,$2) ON CONFLICT DO NOTHING"
		if req.Action == "remove" {
			query = "DELETE FROM channel_moderators WHERE channel_id=$1 AND user_id=$2"
		}
		tag, err := s.db.Exec(ctx, query, owner, id)
		if err != nil {
			s.internal(w, "change moderator", err)
			return
		}
		if tag.RowsAffected() == 0 {
			writeError(w, 400, "moderator list already up to date")
			return
		}
	default:
		writeError(w, 400, "unknown action")
		return
	}
	var names []string
	err = s.db.QueryRow(ctx, `SELECT ARRAY(SELECT name FROM channel_moderators JOIN users ON users.id=user_id WHERE channel_id=$1 ORDER BY lower(name))`, owner).Scan(&names)
	if err != nil {
		s.internal(w, "list moderators", err)
		return
	}
	writeJSON(w, 200, map[string]any{"names": names, "id": id, "name": name})
}
