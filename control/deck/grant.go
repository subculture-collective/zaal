package deck

import (
	"context"
	"encoding/json/v2"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/response"
)

var errNoGrant = errors.New("admin grant required")

// Admin permission and owner consent are separate writes. An ordinary
// settings save (including a stale form) cannot restore an old opt-in.
func (h *Handler) aiAccess(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	ctx := r.Context()
	u, err := h.user(r)
	if err != nil {
		fail(500, "Could not check account.")
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}
	channel := r.PathValue("channel")
	admin := channel != ""
	if admin && u.Role != auth.Admin || !admin && u.Role != auth.Streamer && u.Role != auth.Admin {
		fail(403, "Access denied.")
		return
	}
	if !admin {
		channel = u.Name
	}
	var body struct {
		Enabled *bool `json:"enabled"`
	}
	if r.Method == "PUT" {
		err := json.UnmarshalRead(http.MaxBytesReader(w, r.Body, 1024), &body, json.RejectUnknownMembers(true))
		if err != nil || body.Enabled == nil {
			fail(400, "Choose whether to enable AI.")
			return
		}
	}
	var owner string
	var granted bool
	err = pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT id,name FROM users WHERE lower(name)=lower($1) AND role IN ('streamer','admin') FOR NO KEY UPDATE`, channel).Scan(&owner, &channel); err != nil {
			return err
		}
		if !admin && owner != u.ID {
			return pgx.ErrNoRows
		}
		if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT FROM channel_ai WHERE channel_id=$1 AND enabled)", owner).Scan(&granted); err != nil {
			return err
		}
		if body.Enabled == nil {
			return nil
		}
		enable := *body.Enabled
		if admin {
			if granted == enable {
				return nil
			}
			_, err := tx.Exec(ctx, `INSERT INTO channel_ai(channel_id,enabled,enabled_by,enabled_at) VALUES($1,$3,$2,now())
 ON CONFLICT(channel_id) DO UPDATE SET enabled=$3,enabled_by=CASE WHEN $3 THEN $2::uuid END,enabled_at=CASE WHEN $3 THEN now() END`, owner, u.ID, enable)
			if err != nil {
				return err
			}
			if h.Audit == nil {
				return errors.New("audit unavailable")
			}
			action := "deck_ai_grant"
			if !enable {
				action = "deck_ai_revoke"
			}
			auditCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			if err := h.Audit(auditCtx, chat.Action{Event: chat.Event{Type: action, Channel: "chat:" + auth.Broadcast(channel), AtMS: time.Now().UnixMilli()}, ModeratorID: u.ID, Moderator: u.Name}); err != nil {
				return err
			}
		} else if enable && !granted {
			return errNoGrant
		}
		if !admin || !enable {
			if _, err := tx.Exec(ctx, `INSERT INTO deck_settings(channel_id,ai_enabled) VALUES($1,$2)
 ON CONFLICT(channel_id) DO UPDATE SET ai_enabled=$2`, owner, enable); err != nil {
				return err
			}
		}
		if !enable {
			_, err := tx.Exec(ctx, "UPDATE deck_items SET ai_pending=false WHERE channel_id=$1 AND ai_pending", owner)
			return err
		}
		return nil
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		fail(404, "Channel unavailable.")
	case errors.Is(err, errNoGrant):
		fail(403, "An admin must allow AI first.")
	case err != nil:
		fail(500, "Could not access deck AI settings.")
	case body.Enabled == nil:
		_ = response.WriteJSON(w, 200, map[string]bool{"enabled": granted})
	default:
		h.Publish.DeckChanged(owner)
		w.WriteHeader(204)
	}
}
