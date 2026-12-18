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
		Enabled *bool  `json:"enabled"`
		Budget  *int64 `json:"monthly_budget"`
		Calls   *int64 `json:"monthly_calls"`
	}
	if r.Method == "PUT" {
		err := json.UnmarshalRead(http.MaxBytesReader(w, r.Body, 1024), &body, json.RejectUnknownMembers(true))
		if body.Budget != nil || body.Calls != nil {
			const maxLimit = 1<<53 - 1
			if err != nil || !admin || body.Enabled != nil || body.Budget == nil || body.Calls == nil ||
				*body.Budget < 0 || *body.Calls < 0 || *body.Budget > maxLimit || *body.Calls > maxLimit {
				fail(400, "Enter nonnegative whole numbers for both limits.")
				return
			}
		} else if err != nil || body.Enabled == nil {
			fail(400, "Choose whether to enable AI.")
			return
		}
	}
	var owner string
	var granted bool
	var usage spend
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
		if r.Method != "PUT" {
			var err error
			usage, err = h.spend(ctx, tx, owner)
			return err
		}
		enable := body.Enabled != nil && *body.Enabled
		if admin {
			action := "deck_ai_budget"
			var err error
			if body.Budget != nil {
				_, err = tx.Exec(ctx, `INSERT INTO channel_ai(channel_id,monthly_budget,monthly_calls) VALUES($1,$2,$3)
 ON CONFLICT(channel_id) DO UPDATE SET monthly_budget=$2,monthly_calls=$3`, owner, *body.Budget, *body.Calls)
			} else if granted == enable {
				return nil
			} else {
				action = "deck_ai_grant"
				if !enable {
					action = "deck_ai_revoke"
				}
				_, err = tx.Exec(ctx, `INSERT INTO channel_ai(channel_id,enabled,enabled_by,enabled_at) VALUES($1,$3,$2,now())
 ON CONFLICT(channel_id) DO UPDATE SET enabled=$3,enabled_by=CASE WHEN $3 THEN $2::uuid END,enabled_at=CASE WHEN $3 THEN now() END`, owner, u.ID, enable)
			}
			if err != nil {
				return err
			}
			if h.Audit == nil {
				return errors.New("audit unavailable")
			}
			auditCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
			defer cancel()
			if err := h.Audit(auditCtx, chat.Action{Event: chat.Event{Type: action, Channel: "chat:" + auth.Broadcast(channel), AtMS: time.Now().UnixMilli()}, ModeratorID: u.ID, Moderator: u.Name}); err != nil {
				return err
			}
			if body.Budget != nil {
				return nil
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
	case r.Method != "PUT":
		_ = response.WriteJSON(w, 200, map[string]any{"enabled": granted, "usage": usage})
	default:
		h.Publish.DeckChanged(owner)
		w.WriteHeader(204)
	}
}
