package deck

import (
	"context"
	"encoding/json/v2"
	"errors"
	"mime"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/response"
)

func (h *Handler) submitQuestion(ctx context.Context, tx pgx.Tx, owner string, c intake.Command, text string) error {
	// Serialize this viewer across channels. Start the window after acquiring
	// the lock, even when an intake transaction has waited behind another.
	var viewer string
	err := tx.QueryRow(ctx, "SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", c.UserID).Scan(&viewer)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `INSERT INTO deck_questions(channel_id,submitter_id,body)
 SELECT $1,$2,$3 WHERE NOT EXISTS (SELECT FROM deck_questions
 WHERE submitter_id=$2 AND submitted_at > statement_timestamp()-interval '20 seconds')`, owner, viewer, text)
	if err == nil && tag.RowsAffected() == 1 && c.AfterCommit != nil {
		c.AfterCommit(func() { h.Publish.DeckChanged(owner) })
	}
	return err
}

type question struct {
	ID        string `json:"id"`
	Text      string `json:"text"`
	Submitter string `json:"submitter"`
	Status    string `json:"status"`
	Showing   bool   `json:"showing"`
}

func (h *Handler) questions(ctx context.Context, owner string, triage bool) ([]question, error) {
	rows, err := h.db.Query(ctx, `SELECT q.id,q.body,u.name,q.status,q.showing
 FROM deck_questions q JOIN users u ON u.id=q.submitter_id
 WHERE q.channel_id=$1 AND q.status<>'answered' AND ($2 OR q.status='approved')
 ORDER BY q.showing DESC,q.submitted_at DESC,q.id LIMIT 100`, owner, triage)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[question])
}

func (h *Handler) questionAction(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	u, err := h.user(r)
	if err != nil {
		fail(500, "Could not check account.")
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}
	id := r.PathValue("id")
	var in struct {
		Action string `json:"action"`
	}
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "application/json" || uuid.Validate(id) != nil || json.UnmarshalRead(http.MaxBytesReader(w, r.Body, 1024), &in, json.RejectUnknownMembers(true)) != nil {
		fail(400, "Invalid question action.")
		return
	}
	switch in.Action {
	case "approve", "show", "hide", "answered":
	default:
		fail(400, "Invalid question action.")
		return
	}
	if h.Audit == nil {
		fail(503, "Audit log unavailable.")
		return
	}
	ctx := r.Context()
	var owner, channel string
	err = pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		// Serialize switches with answers and recheck access under the channel lock.
		if err := tx.QueryRow(ctx, `SELECT id,name FROM users WHERE lower(name)=lower($1)
 AND role IN ('streamer','admin') FOR NO KEY UPDATE`, r.PathValue("channel")).Scan(&owner, &channel); err != nil {
			return err
		}
		triage, err := auth.CanModerate(ctx, tx, u.ID, owner)
		if err != nil {
			return err
		}
		play := u.ID == owner || u.Role == auth.Admin
		if !play {
			var p Powers
			err := tx.QueryRow(ctx, `SELECT can_triage,can_set_now_playing FROM deck_helpers
 WHERE channel_id=$1 AND user_id=$2 FOR SHARE`, owner, u.ID).Scan(&p.Triage, &p.NowPlaying)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
			triage, play = triage || p.Triage, p.NowPlaying
		}
		switch in.Action {
		case "approve":
			if !triage {
				return errDeckAccess
			}
		case "answered":
			if !triage && !play {
				return errDeckAccess
			}
		case "show", "hide":
			if !play {
				return errDeckAccess
			}
		}
		if in.Action == "show" {
			if _, err := tx.Exec(ctx, "UPDATE deck_questions SET showing=false WHERE channel_id=$1 AND showing AND id<>$2", owner, id); err != nil {
				return err
			}
		}
		// A reviewer cannot take a question off air. A playback-only helper
		// cannot read or close a pending question.
		tag, err := tx.Exec(ctx, `UPDATE deck_questions SET
 status=CASE $3 WHEN 'approve' THEN 'approved' WHEN 'answered' THEN 'answered' ELSE status END,
 showing=($3='show')
 WHERE channel_id=$1 AND id=$2 AND CASE $3
 WHEN 'approve' THEN status='pending'
 WHEN 'answered' THEN (status='pending' AND $4 OR status='approved' AND (NOT showing OR $5))
 WHEN 'show' THEN status='approved' AND NOT showing
 WHEN 'hide' THEN showing END`, owner, id, in.Action, triage, play)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return pgx.ErrNoRows
		}
		auditCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		return h.Audit(auditCtx, chat.Action{Event: chat.Event{Type: "deck_question_" + in.Action, Channel: "chat:" + auth.Broadcast(channel), ID: id, AtMS: time.Now().UnixMilli()}, ModeratorID: u.ID, Moderator: u.Name})
	})
	switch {
	case errors.Is(err, errDeckAccess):
		fail(403, "Question permission required.")
	case errors.Is(err, pgx.ErrNoRows):
		fail(409, "This question has changed. Refresh the list.")
	case err != nil:
		fail(500, "Could not update the question.")
	default:
		h.Publish.DeckChanged(owner)
		w.WriteHeader(204)
	}
}
