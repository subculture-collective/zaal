package auth

import (
	"context"
	"errors"
	"net/http"

	"github.com/jackc/pgx/v5"
)

// CanModerate checks current roles and grants. Both IDs are users.id UUIDs.
// A channel belongs to a streamer or admin.
func CanModerate(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, userID, channelID string) (bool, error) {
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
	if req.Action == "arrival" || req.Action == "check" {
		var created int64
		var vip, verified bool
		if err = s.db.QueryRow(ctx, `SELECT (extract(epoch from created_at)*1000)::bigint,
 EXISTS (SELECT FROM channel_vips WHERE channel_id=NULLIF($2,'')::uuid AND user_id=users.id),
 email_verified_at IS NOT NULL
 FROM users WHERE id=$1`, req.Actor, owner).Scan(&created, &vip, &verified); err != nil {
			s.internal(w, "read account", err)
			return
		}
		var count int
		if req.Action == "arrival" && !allowed {
			count, err = s.arrivals(ctx, owner, req.Actor)
			if err != nil {
				s.internal(w, "count arrivals", err)
				return
			}
		}
		writeJSON(w, 200, map[string]any{"allowed": allowed, "vip": vip, "createdMS": created, "arrivals": count, "verified": verified})
		return
	}
	if !allowed || req.Actor != owner {
		writeError(w, 403, "channel owner required")
		return
	}
	// VIPs are a second list of the same shape, which gives no moderation.
	table, action, kind := "channel_moderators", req.Action, "moderator"
	switch req.Action {
	case "vips":
		table, action, kind = "channel_vips", "list", "VIP"
	case "vip":
		table, action, kind = "channel_vips", "grant", "VIP"
	case "unvip":
		table, action, kind = "channel_vips", "remove", "VIP"
	}
	var id, name string
	switch action {
	case "list":
	case "grant", "remove":
		err = s.db.QueryRow(ctx, "SELECT id,name FROM users WHERE lower(name)=lower($1) AND id<>$2", req.Name, owner).Scan(&id, &name)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 400, "choose another account by name")
			return
		}
		if err != nil {
			s.internal(w, "find account", err)
			return
		}
		query := "INSERT INTO " + table + " VALUES ($1,$2) ON CONFLICT DO NOTHING"
		if action == "remove" {
			query = "DELETE FROM " + table + " WHERE channel_id=$1 AND user_id=$2"
		}
		tag, err := s.db.Exec(ctx, query, owner, id)
		if err != nil {
			s.internal(w, "change "+kind, err)
			return
		}
		if tag.RowsAffected() == 0 {
			writeError(w, 400, kind+" list already up to date")
			return
		}
	default:
		writeError(w, 400, "unknown action")
		return
	}
	var names []string
	err = s.db.QueryRow(ctx, "SELECT ARRAY(SELECT name FROM "+table+" JOIN users ON users.id=user_id WHERE channel_id=$1 ORDER BY lower(name))", owner).Scan(&names)
	if err != nil {
		s.internal(w, "list "+kind+"s", err)
		return
	}
	writeJSON(w, 200, map[string]any{"names": names, "id": id, "name": name})
}

// Count accounts once per room. Only accounts under a day old refresh their
// arrival time on repeat attempts. Older accounts count on their first attempt.
func (s *Service) arrivals(ctx context.Context, owner, user string) (int, error) {
	if owner == "" {
		return 0, nil
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	if _, err = tx.Exec(ctx, `SELECT id FROM users WHERE id=$1 FOR UPDATE`, owner); err != nil {
		return 0, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO chat_arrivals(channel_id,user_id) VALUES ($1,$2)
 ON CONFLICT (channel_id,user_id) DO UPDATE SET arrived_at=now()
 WHERE EXISTS(SELECT FROM users WHERE id=$2 AND created_at>now()-interval '1 day')`, owner, user); err != nil {
		return 0, err
	}
	var count int
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM chat_arrivals WHERE channel_id=$1 AND arrived_at>now()-interval '1 minute'`, owner).Scan(&count); err != nil {
		return 0, err
	}
	return count, tx.Commit(ctx)
}
