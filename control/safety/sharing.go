package safety

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type audience struct {
	Source     uuid.UUID   `json:"source"`
	Recipients []uuid.UUID `json:"recipients"`
}

func validExplanation(s string) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= 1000 && !strings.ContainsRune(s, 0) && !strings.Contains(s, tokenPrefix)
}

func publish(ctx context.Context, tx pgx.Tx, room string, c change) error {
	if !validExplanation(c.Explanation) || len(c.Audiences) == 0 || len(c.Messages) == 0 || len(c.Messages) > 100 {
		return badChange
	}
	var flag int64
	err := tx.QueryRow(ctx, `SELECT id FROM chatter_flags WHERE id=$1 AND channel_id=$2 AND withdrawn_at IS NULL AND expires_at>now() FOR UPDATE`, c.ID, room).Scan(&flag)
	if errors.Is(err, pgx.ErrNoRows) {
		return badChange
	}
	if err != nil {
		return err
	}
	for _, a := range c.Audiences {
		// An invitation accepted while the preview was open cannot expand it.
		var id uuid.UUID
		err = tx.QueryRow(ctx, `INSERT INTO safety_publications(flag_id,source_id,explanation)
 SELECT $1,id,$3 FROM safety_current_members WHERE channel_id=$2 AND id=$4
 ON CONFLICT DO NOTHING RETURNING id`, flag, room, c.Explanation, a.Source).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return badChange
		}
		if err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `INSERT INTO safety_deliveries(publication_id,recipient_id)
 SELECT $1,r.id FROM safety_current_members s JOIN safety_current_members r USING(group_id)
 JOIN safety_publications p ON p.id=$1 AND p.source_id=s.id
 WHERE s.id=$2 AND r.id<>s.id AND r.id=ANY($3) AND r.joined_at<=p.shared_at`, id, a.Source, a.Recipients)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 || tag.RowsAffected() != int64(len(a.Recipients)) {
			return badChange
		}
		tag, err = tx.Exec(ctx, `INSERT INTO safety_evidence
 SELECT $1,message_id FROM chatter_flag_messages WHERE flag_id=$2 AND message_id=ANY($3)`, id, flag, c.Messages)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != int64(len(c.Messages)) {
			return badChange
		}
	}
	return nil
}

func changeDelivery(ctx context.Context, tx pgx.Tx, room, actor string, c change) error {
	var query string
	args := []any{room, c.Share}
	switch c.Action {
	case "unshare":
		query = `UPDATE safety_publications p SET revoked_at=now() FROM chatter_flags f
 WHERE p.flag_id=f.id AND f.channel_id=$1 AND p.id=$2 AND p.revoked_at IS NULL`
	case "report":
		if !validExplanation(c.Explanation) {
			return badChange
		}
		args = append(args, c.Explanation)
		query = `INSERT INTO safety_misuse(delivery_id,reason) SELECT id,$3 FROM safety_active_deliveries
 WHERE recipient=$1 AND id=$2 AND arrived_at IS NOT NULL ON CONFLICT DO NOTHING`
	case "watching", "dismissed", "banned":
		args = append(args, c.Action, actor)
		query = `INSERT INTO chatter_flag_reviews(delivery_id,decision,actor_id)
 SELECT id,$3,$4 FROM safety_active_deliveries WHERE recipient=$1 AND id=$2 AND arrived_at IS NOT NULL`
	default:
		return badChange
	}
	tag, err := tx.Exec(ctx, query, args...)
	if err == nil && tag.RowsAffected() != 1 {
		return badChange
	}
	return err
}

// Explicit projection for other channels. Never serialize a flag or watch-log row.
const warningFields = `'id',d.id,'name',u.name,'channel',c.name,'category',d.category,
 'created',d.created_at,'shared',d.shared_at,'expires',d.expires_at,'arrived',d.arrived_at,
 'explanation',d.explanation,'evidence',ARRAY(
 SELECT jsonb_build_object('at',m.sent_at,'text',m.body)
 FROM safety_evidence e JOIN safety_messages m ON e.message_id=m.id
 JOIN chatter_flag_messages fm ON fm.flag_id=d.flag_id AND fm.message_id=m.id
 WHERE e.publication_id=d.publication_id AND m.channel_id=d.channel_id AND m.user_id=d.user_id
 ORDER BY m.sent_at,m.id)`

const warnings = `SELECT to_jsonb(ARRAY(SELECT jsonb_build_object(` + warningFields + `,
 'reported',EXISTS(SELECT FROM safety_misuse WHERE delivery_id=d.id),
 'decision',(SELECT decision FROM chatter_flag_reviews WHERE delivery_id=d.id ORDER BY decided_at DESC LIMIT 1))
 FROM safety_active_deliveries d JOIN users c ON c.id=d.channel_id JOIN users u ON u.id=d.user_id
 WHERE d.recipient=$1 AND d.arrived_at IS NOT NULL ORDER BY d.arrived_at DESC,d.id))`

func readWarnings(w http.ResponseWriter, r *http.Request, db *pgxpool.Pool, room string) {
	var data json.RawMessage
	if err := db.QueryRow(r.Context(), warnings, room).Scan(&data); err != nil {
		w.WriteHeader(500)
		return
	}
	_ = response.WriteJSON(w, 200, data)
}

func adminFlags(db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		actor, err := user(r)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if actor == nil || actor.Role != "admin" {
			w.WriteHeader(403)
			return
		}
		ctx := r.Context()
		if r.Method == "POST" {
			var c change
			if !decodeChange(w, r, &c) || !validExplanation(c.Explanation) {
				w.WriteHeader(400)
				return
			}
			tag, err := db.Exec(ctx, `UPDATE chatter_flags SET withdrawn_at=now(),removed_by=$1,removal_reason=$2
 WHERE id=$3 AND withdrawn_at IS NULL AND expires_at>now() AND EXISTS(SELECT FROM users WHERE id=$1 AND role='admin')`, actor.ID, c.Explanation, c.ID)
			if err != nil {
				w.WriteHeader(500)
			} else if tag.RowsAffected() != 1 {
				w.WriteHeader(400)
			} else {
				w.WriteHeader(204)
			}
			return
		}
		var data json.RawMessage
		err = db.QueryRow(ctx, `SELECT to_jsonb(ARRAY(SELECT jsonb_build_object(`+warningFields+`,
 'flag',d.flag_id,'reason',m.reason) FROM safety_misuse m JOIN safety_active_deliveries d ON d.id=m.delivery_id
 JOIN users c ON c.id=d.channel_id JOIN users u ON u.id=d.user_id ORDER BY m.reported_at))
 FROM users WHERE id=$1 AND role='admin'`, actor.ID).Scan(&data)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		_ = response.WriteJSON(w, 200, data)
	}
}

// Only chatd can resolve a warning to the target of a manual ban. Recheck
// the live channel grant even if the gateway token carries an old role.
func warningBan(w http.ResponseWriter, r *http.Request, db *pgxpool.Pool, e event) {
	ctx := r.Context()
	var room, viewer string
	err := db.QueryRow(ctx, `SELECT recipient,user_id FROM safety_active_deliveries d
 JOIN users c ON c.id=d.recipient WHERE d.id=$1 AND lower(c.name)=$2 AND arrived_at IS NOT NULL`, e.Warning, e.Channel).Scan(&room, &viewer)
	if err != nil {
		w.WriteHeader(403)
		return
	}
	allowed, err := auth.CanModerate(ctx, db, e.Actor, room)
	if err != nil || !allowed {
		w.WriteHeader(403)
		return
	}
	if e.Action == "check-ban" {
		_ = response.WriteJSON(w, 200, viewer)
		return
	}
	if e.UserID != viewer {
		w.WriteHeader(403)
		return
	}
	err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		return changeDelivery(ctx, tx, room, e.Actor, change{Action: "banned", Share: e.Warning})
	})
	if err != nil {
		w.WriteHeader(409)
		return
	}
	w.WriteHeader(204)
}
