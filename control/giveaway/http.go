package giveaway

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type Handler struct {
	DB     *pgxpool.Pool
	User   func(*http.Request) (*auth.User, error)
	Broker jetstream.JetStream
	Notify func(string, string)
	Audit  func(context.Context, chat.Action) error
}

const (
	active  = "GET /api/giveaways/{channel}"
	history = "GET /api/giveaways/{channel}/history"
	start   = "POST /api/giveaways/{channel}"
	entry   = "POST /api/giveaways/{channel}/{id}/entries"
	reroll  = "POST /api/giveaways/{channel}/{id}/reroll"
)

func (h Handler) Routes(mux *http.ServeMux) {
	protect := http.NewCrossOriginProtection()
	for _, route := range []string{active, history, start, entry, reroll} {
		mux.Handle(route, protect.Handler(http.HandlerFunc(h.serve)))
	}
}

func (h Handler) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, message string) {
		_ = response.WriteJSON(w, status, map[string]string{"error": message})
	}
	internal := func() { fail(500, "Could not access giveaways.") }
	ctx := r.Context()
	channel := strings.ToLower(r.PathValue("channel"))
	var owner string
	err := h.DB.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", channel).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(404, "Channel not found.")
		return
	}
	if err != nil {
		internal()
		return
	}
	u, err := h.User(r)
	if err != nil {
		internal()
		return
	}
	if r.Pattern == active {
		var user string
		if u != nil {
			user = u.ID
		}
		var result json.RawMessage
		err = h.DB.QueryRow(ctx, `SELECT json_build_object('id',id,'prize',prize,'keyword',keyword,
 'ends_at',ends_at,'days',days,'minutes',minutes,'cost',cost,'winners',winners,
 'entered',EXISTS(SELECT FROM giveaway_entries WHERE giveaway_id=g.id AND user_id=nullif($2,'')::uuid))
 FROM giveaways g WHERE channel_id=$1 AND rounds=0 AND ends_at>clock_timestamp()`, owner, user).Scan(&result)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			internal()
			return
		}
		_ = response.WriteJSON(w, 200, result)
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}
	if r.Pattern != entry && owner != u.ID {
		fail(403, "Only the channel owner can manage giveaways.")
		return
	}
	id := r.PathValue("id")
	if (r.Pattern == entry || r.Pattern == reroll) && (len(id) != 36 || uuid.Validate(id) != nil) {
		fail(400, "Invalid giveaway.")
		return
	}
	decode := func(v any) bool {
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		d.DisallowUnknownFields()
		return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
	}
	action := "giveaway"
	switch r.Pattern {
	case history:
		var result json.RawMessage
		err = h.DB.QueryRow(ctx, `SELECT coalesce(json_agg(item ORDER BY ends_at DESC),'[]') FROM (
 SELECT id,prize,ends_at,keyword,cost,days,minutes,winners,rounds,
 (SELECT count(*) FROM giveaway_entries WHERE giveaway_id=g.id) AS entries,
 ends_at>now()-interval '30 days' AS retained,
 EXISTS(SELECT FROM giveaway_entries e WHERE e.giveaway_id=g.id AND NOT EXISTS
 (SELECT FROM giveaway_winners w WHERE w.giveaway_id=g.id AND w.user_id=e.user_id)) AS remaining,
 ARRAY(SELECT json_build_object('round',d.round,'seed',encode(d.seed,'hex'),'at',d.drawn_at,
 'names',ARRAY(SELECT coalesce(u.name,'deleted user') FROM giveaway_winners w LEFT JOIN users u ON u.id=w.user_id
 WHERE w.giveaway_id=g.id AND w.round=d.round ORDER BY w.place))
 FROM giveaway_draws d WHERE d.giveaway_id=g.id ORDER BY d.round DESC) AS draws
 FROM giveaways g WHERE channel_id=$1 ORDER BY ends_at DESC LIMIT 30) item`, owner).Scan(&result)
		if err != nil {
			internal()
			return
		}
		_ = response.WriteJSON(w, 200, result)
		return
	case start:
		var s settings
		if !decode(&s) || !s.valid() {
			fail(400, "Check the prize, keyword, duration (15–3600 seconds), winners (1–50) and eligibility.")
			return
		}
		if h.Broker != nil {
			taken, e := chat.CommandTaken(ctx, h.Broker, channel, s.Keyword)
			if e != nil {
				internal()
				return
			}
			if taken {
				fail(409, "Choose a keyword that this channel does not already use.")
				return
			}
		}
		err = h.DB.QueryRow(ctx, `INSERT INTO giveaways(channel_id,prize,keyword,ends_at,winners,days,minutes,cost)
 VALUES($1,$2,$3,clock_timestamp()+$4::int*interval '1 second',$5,$6,$7,$8)
 ON CONFLICT DO NOTHING RETURNING id`, owner, s.Prize, s.Keyword, s.Seconds, s.Winners, s.Days, s.Minutes, s.Cost).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(409, "A giveaway is already running.")
			return
		}
	case entry:
		if h.Broker != nil {
			allowed, e := chat.CanEarn(ctx, h.Broker, channel+".hang", u.ID)
			if e != nil {
				internal()
				return
			}
			if !allowed {
				fail(403, "You cannot enter while banned or timed out.")
				return
			}
		}
		err = pgx.BeginFunc(ctx, h.DB, func(tx pgx.Tx) error { return enter(ctx, tx, owner, u.ID, id) })
	case reroll:
		var body struct {
			Round int `json:"round"`
		}
		if !decode(&body) || body.Round < 1 {
			fail(400, "Select a previous draw.")
			return
		}
		action = "giveawayReroll"
		err = draw(ctx, h.DB, owner, id, body.Round)
	}
	if err != nil {
		if msg := reason(err); msg != "" {
			fail(409, msg)
		} else {
			internal()
		}
		return
	}
	if r.Pattern != entry && h.Audit != nil {
		a := chat.Action{Event: chat.Event{Channel: "chat:" + channel + ".hang", Type: action, ID: id, AtMS: time.Now().UnixMilli()}, ModeratorID: u.ID, Moderator: u.Name}
		if err := h.Audit(ctx, a); err != nil {
			log.Print("giveaway audit failed")
		}
	}
	if r.Pattern == start && h.Notify != nil {
		h.Notify(channel, "giveaway")
	}
	w.WriteHeader(204)
}
