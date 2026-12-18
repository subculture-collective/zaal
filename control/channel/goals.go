package channel

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/internal/events"
)

type goals struct {
	Kind    string   `json:"kind"`
	Label   string   `json:"label"`
	Current int32    `json:"current"`
	Target  int32    `json:"target"`
	Items   []string `json:"items"`
}

// OBS knows the account ID from its events grant. The desk uses the public name.
func (h *Handler) getGoals(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("owner")
	if id == "" {
		var err error
		id, err = h.channel(r.Context(), r.PathValue("channel"))
		if err != nil {
			h.fail(w, err)
			return
		}
	}
	if uuid.Validate(id) != nil {
		h.fail(w, errNoChannel)
		return
	}
	var g goals
	var followers int64
	err := h.db.QueryRow(r.Context(), `SELECT coalesce(settings,'{}'), (SELECT count(*) FROM follows WHERE channel_id=u.id)
 FROM users u LEFT JOIN channel_goals ON user_id=u.id WHERE u.id=$1 AND u.role IN ('streamer','admin')`, id).Scan(&g, &followers)
	if errors.Is(err, pgx.ErrNoRows) {
		err = errNoChannel
	}
	if err != nil {
		h.fail(w, err)
		return
	}
	if g.Items == nil {
		g.Items = []string{}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, struct {
		goals
		Followers int64 `json:"followers"`
	}{g, followers})
}

func (h *Handler) putGoals(w http.ResponseWriter, r *http.Request) {
	_, id, err := h.editor(w, r, h.limit)
	if err != nil {
		h.fail(w, err)
		return
	}
	if media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); media != "application/json" {
		h.fail(w, &httpError{415, "send application/json"})
		return
	}
	var g goals
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&g) != nil || g.Items == nil || len(g.Items) > 20 {
		h.fail(w, badRequest("send up to 20 ticker items"))
		return
	}
	for i, item := range g.Items {
		item = strings.TrimSpace(item)
		if item == "" || utf8.RuneCountInString(item) > 160 {
			h.fail(w, badRequest("ticker items need 1–160 characters"))
			return
		}
		g.Items[i] = item
	}
	g.Label = strings.TrimSpace(g.Label)
	switch g.Kind {
	case "":
		g = goals{Items: g.Items}
	case "followers":
		g.Label = "Followers"
		g.Current = 0
	case "custom":
		if g.Label == "" || utf8.RuneCountInString(g.Label) > 60 || g.Current < 0 {
			h.fail(w, badRequest("invalid custom goal"))
			return
		}
	default:
		h.fail(w, badRequest("unknown goal"))
		return
	}
	if g.Kind != "" && g.Target <= 0 {
		h.fail(w, badRequest("target must be positive"))
		return
	}
	_, err = h.db.Exec(r.Context(), `INSERT INTO channel_goals(user_id,settings) VALUES($1,$2)
 ON CONFLICT(user_id) DO UPDATE SET settings=excluded.settings,
 reached=channel_goals.reached AND (channel_goals.settings - 'items' - 'current')=(excluded.settings - 'items' - 'current')
 AND ($3::boolean)`, id, g, g.Kind == "followers" || g.Current >= g.Target)
	if err != nil {
		h.fail(w, err)
		return
	}
	if h.Publish != nil && g.Kind != "" {
		PublishGoal(r.Context(), h.db, h.Publish, id)
	}
	h.getGoals(w, r)
}

// PublishGoal claims the crossing once, even if concurrent follows both
// see a completed goal. Editing only ticker text keeps the same goal.
func PublishGoal(ctx context.Context, db *pgxpool.Pool, publish events.Publish, owner string) {
	var level int
	err := db.QueryRow(ctx, `UPDATE channel_goals SET reached=true WHERE user_id=$1 AND NOT reached
 AND (settings->>'target')::int <= CASE settings->>'kind'
 WHEN 'custom' THEN (settings->>'current')::int
 WHEN 'followers' THEN (SELECT count(*) FROM follows WHERE channel_id=$1) END
 RETURNING (settings->>'target')::int`, owner).Scan(&level)
	if err == nil {
		publish(owner, "goal.reached", strconv.Itoa(level))
	} else if !errors.Is(err, pgx.ErrNoRows) {
		log.Printf("goal crossing: %v", err)
	}
}
