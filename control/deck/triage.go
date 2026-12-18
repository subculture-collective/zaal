package deck

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type pending struct {
	ID        string    `json:"id"`
	URL       string    `json:"url"`
	Title     string    `json:"title"`
	Kind      string    `json:"kind"`
	Submitter string    `json:"submitter"`
	Submitted time.Time `json:"submitted_at"`
}

type decision struct {
	Action  string `json:"action"`
	Notes   string `json:"notes"`
	Warning string `json:"trigger_warning"`
	Segment string `json:"segment"`
}

func (d decision) valid() bool {
	return (d.Action == "approve" || d.Action == "reject") &&
		validAnnotations(d.Notes, d.Segment) && !strings.ContainsRune(d.Warning, 0) && utf8.RuneCountInString(d.Warning) <= 200
}

func validAnnotations(notes, segment string) bool {
	return !strings.ContainsRune(notes+segment, 0) && utf8.RuneCountInString(notes) <= 1000 && utf8.RuneCountInString(segment) <= 80
}

func (h *Handler) triage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	internal := func() { fail(500, "Could not access the queue.") }
	ctx := r.Context()
	u, err := h.user(r)
	if err != nil {
		internal()
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}
	channel := r.PathValue("channel")
	var owner string
	err = h.db.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=lower($1) AND role IN ('streamer','admin')", channel).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(404, "Channel unavailable.")
		return
	}
	if err != nil {
		internal()
		return
	}
	allowed, err := auth.CanModerate(ctx, h.db, u.ID, owner)
	if err != nil {
		internal()
		return
	}
	play := owner == u.ID || u.Role == auth.Admin
	if !allowed || (!play && r.Method == "GET") {
		p, err := HelperPowers(ctx, h.db, owner, u.ID)
		if err != nil {
			internal()
			return
		}
		play = play || p.NowPlaying
		if !allowed && !p.Triage {
			fail(403, "Triage access required.")
			return
		}
	}
	switch r.Method {
	case "HEAD":
		w.WriteHeader(204)
	case "POST":
		h.deckToken(w, owner)
	case "GET":
		rows, err := h.db.Query(ctx, `SELECT id,url,coalesce(title,''),kind,coalesce(submitter_name,'deleted user'),submitted_at
 FROM deck_items WHERE channel_id=$1 AND status='pending' ORDER BY submitted_at DESC,id DESC LIMIT 100`, owner)
		if err != nil {
			internal()
			return
		}
		items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[pending])
		if err != nil {
			internal()
			return
		}
		rows, err = h.db.Query(ctx, `SELECT name FROM deck_segments WHERE channel_id=$1 ORDER BY position,id`, owner)
		if err != nil {
			internal()
			return
		}
		segments, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			internal()
			return
		}
		questions, err := h.questions(ctx, owner, true)
		if err != nil {
			internal()
			return
		}
		_ = response.WriteJSON(w, 200, map[string]any{"items": items, "segments": segments, "questions": questions, "can_set_now_playing": play})
	case "PUT":
		var d decision
		id := r.PathValue("id")
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
		dec.DisallowUnknownFields()
		if uuid.Validate(id) != nil || media != "application/json" || dec.Decode(&d) != nil || dec.Decode(new(any)) != io.EOF || !d.valid() {
			fail(400, "Invalid triage decision.")
			return
		}
		if h.Audit == nil {
			fail(503, "Audit log unavailable.")
			return
		}
		err = h.decide(ctx, owner, channel, u, id, d)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(409, "This item is no longer pending.")
			return
		}
		if err != nil {
			internal()
			return
		}
		h.Publish.DeckChanged(owner)
		w.WriteHeader(204)
	}
}

func (h *Handler) decide(ctx context.Context, owner, channel string, u *auth.User, id string, d decision) error {
	return pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		// Serialize segment creation and appends within one channel.
		if _, err := tx.Exec(ctx, "SELECT FROM users WHERE id=$1 FOR NO KEY UPDATE", owner); err != nil {
			return err
		}
		segment, err := deckSegment(ctx, tx, owner, d.Segment)
		if err != nil {
			return err
		}
		result, err := tx.Exec(ctx, `UPDATE deck_items SET moderator_notes=$3,trigger_warning=$4,segment_id=$5,
 status=CASE WHEN $6 THEN 'approved' ELSE 'rejected' END,
 approver_id=CASE WHEN $6 THEN $7::uuid END,approved_at=CASE WHEN $6 THEN now() END,
 position=CASE WHEN $6 THEN (SELECT coalesce(max(position)+1,0) FROM deck_items WHERE channel_id=$1 AND status='approved') ELSE position END
 WHERE channel_id=$1 AND id=$2 AND status='pending'`, owner, id, strings.TrimSpace(d.Notes), strings.TrimSpace(d.Warning), segment, d.Action == "approve", u.ID)
		if err != nil {
			return err
		}
		if result.RowsAffected() != 1 {
			return pgx.ErrNoRows
		}
		if d.Action == "approve" {
			if err := queueAI(ctx, tx, id); err != nil {
				return err
			}
		}
		auditCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		return h.Audit(auditCtx, chat.Action{Event: chat.Event{Type: "deck_" + d.Action, Channel: "chat:" + auth.Broadcast(channel), AtMS: time.Now().UnixMilli()}, ModeratorID: u.ID, Moderator: u.Name})
	})
}

func (h *Handler) deckToken(w http.ResponseWriter, owner string) {
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	if len(h.TokenSecret) == 0 {
		fail(503, "Events unavailable.")
		return
	}
	feed := events.DeckFeed(owner)
	expires := time.Now().UTC().Add(chattoken.TTL).Truncate(time.Second)
	token, err := chattoken.Events(h.TokenSecret, feed, expires)
	if err != nil {
		fail(500, "Could not grant event access.")
		return
	}
	_ = response.WriteJSON(w, 200, map[string]any{"channel": "events:" + feed, "token": token, "expires_at": expires})
}

// Callers hold the channel lock while finding or appending a segment.
func deckSegment(ctx context.Context, tx pgx.Tx, owner, label string) (*string, error) {
	var segment *string
	if name := strings.TrimSpace(label); name != "" {
		err := tx.QueryRow(ctx, `SELECT id FROM deck_segments WHERE channel_id=$1 AND lower(name)=lower($2) ORDER BY position,id LIMIT 1`, owner, name).Scan(&segment)
		if errors.Is(err, pgx.ErrNoRows) {
			err = tx.QueryRow(ctx, `INSERT INTO deck_segments(channel_id,name,position)
 SELECT $1,$2,coalesce(max(position)+1,0) FROM deck_segments WHERE channel_id=$1 RETURNING id`, owner, name).Scan(&segment)
		}
		if err != nil {
			return nil, err
		}
	}
	return segment, nil
}
