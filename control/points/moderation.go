package points

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type Moderation struct {
	DB    *pgxpool.Pool
	User  func(*http.Request) (*auth.User, error)
	Audit func(context.Context, chat.Action) error
}

func (h Moderation) Routes(mux *http.ServeMux) {
	const path = "/api/channels/{channel}/points/manage"
	mux.HandleFunc("GET "+path, h.serve)
	mux.Handle("POST "+path, http.NewCrossOriginProtection().Handler(http.HandlerFunc(h.serve)))
}

type adjustment struct {
	Action  string `json:"action"`
	Viewer  string `json:"viewer"`
	Amount  int32  `json:"amount"`
	Confirm string `json:"confirm"`
}

var errAudit = errors.New("Point changes require the audit log.")

func (h Moderation) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, message string) {
		_ = response.WriteJSON(w, status, map[string]string{"error": message})
	}
	internal := func() { fail(500, "Could not manage points.") }
	ctx := r.Context()
	u, err := h.User(r)
	if err != nil {
		internal()
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}
	channel := strings.ToLower(r.PathValue("channel"))
	var owner string
	err = h.DB.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", channel).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(404, "Channel not found.")
		return
	}
	if err != nil {
		internal()
		return
	}
	allowed, err := auth.CanModerate(ctx, h.DB, u.ID, owner)
	if err != nil {
		internal()
		return
	}
	if !allowed {
		fail(403, "Only the channel owner or a moderator can change points.")
		return
	}
	if r.Method == "GET" || r.Method == "HEAD" {
		_ = response.WriteJSON(w, 200, map[string]bool{"owner": owner == u.ID})
		return
	}
	var change adjustment
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	d.DisallowUnknownFields()
	if d.Decode(&change) != nil || d.Decode(new(any)) != io.EOF {
		fail(400, "Invalid point change.")
		return
	}
	switch change.Action {
	case "reset":
		if owner != u.ID {
			fail(403, "Only the channel owner can reset points.")
			return
		}
		if change.Confirm != channel || change.Viewer != "" || change.Amount != 0 {
			fail(400, "Confirm the channel before resetting points.")
			return
		}
	case "grant", "remove":
		if change.Amount <= 0 || change.Viewer == "" || change.Confirm != "" {
			fail(400, "Enter a viewer and a positive whole number of points.")
			return
		}
	default:
		fail(400, "Unknown point action.")
		return
	}
	err = h.apply(ctx, owner, channel, u, change)
	switch {
	case err == nil:
		w.WriteHeader(204)
	case errors.Is(err, pgx.ErrNoRows):
		fail(404, "Viewer not found.")
	case errors.Is(err, ErrInsufficient):
		fail(409, "That viewer has too few points.")
	case errors.Is(err, errAudit):
		fail(503, errAudit.Error())
	default:
		internal()
	}
}

func (h Moderation) apply(ctx context.Context, owner, channel string, actor *auth.User, change adjustment) error {
	if h.Audit == nil {
		return errAudit
	}
	return pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error {
		reason := "points_" + change.Action
		key := reason + ":" + uuid.NewString()
		action := chat.Action{
			Event:       chat.Event{Type: reason, Channel: "chat:" + auth.Broadcast(channel)},
			ModeratorID: actor.ID, Moderator: actor.Name,
		}
		if change.Action == "reset" {
			// Wait for in-flight writes before the next statement takes its snapshot.
			if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('points:' || $1::uuid::text,0))", owner); err != nil {
				return err
			}
			tag, err := tx.Exec(ctx, `INSERT INTO point_ledger(channel_id,user_id,entry_key,reason,amount)
 SELECT channel_id,user_id,$2,$3,-sum(amount) FROM point_ledger
 WHERE channel_id=$1 GROUP BY channel_id,user_id HAVING sum(amount)<>0`, owner, key, reason)
			if err != nil {
				return err
			}
			action.Users = int(tag.RowsAffected())
		} else {
			if err := tx.QueryRow(ctx, "SELECT id,name FROM users WHERE lower(name)=lower($1)", change.Viewer).Scan(&action.UserID, &action.User); err != nil {
				return err
			}
			action.Affected = int(change.Amount)
			amount := int64(change.Amount)
			if change.Action == "remove" {
				amount = -amount
			}
			if err := Apply(ctx, tx, owner, action.UserID, key, reason, amount); err != nil {
				return err
			}
		}
		action.AtMS = time.Now().UnixMilli()
		auditCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		if err := h.Audit(auditCtx, action); err != nil {
			return errAudit
		}
		return nil
	})
}
