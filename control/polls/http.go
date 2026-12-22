package polls

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/response"
	"github.com/subculture-collective/zaal/control/points"
)

type Handler struct {
	DB      *pgxpool.Pool
	User    func(*http.Request) (*auth.User, error)
	Notify  func(string, string)
	Publish events.Publish
	Audit   func(context.Context, chat.Action) error
}

const (
	readPoll    = "GET /api/polls/{channel}"
	checkAccess = "GET /api/polls/{channel}/manage"
	startPoll   = "POST /api/polls/{channel}"
	votePoll    = "POST /api/polls/{channel}/votes"
)

func (h Handler) Routes(mux *http.ServeMux) {
	protect := http.NewCrossOriginProtection()
	for _, route := range []string{readPoll, checkAccess, startPoll, votePoll} {
		mux.Handle(route, protect.Handler(http.HandlerFunc(h.serve)))
	}
}

func (h Handler) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, message string) {
		_ = response.WriteJSON(w, status, map[string]string{"error": message})
	}
	internal := func() { fail(500, "Could not access polls.") }
	ctx := r.Context()
	var owner, name string
	// The paired browser source knows the channel UUID. Chat uses its name.
	key := r.PathValue("channel")
	query := "SELECT id,lower(name) FROM users WHERE role IN ('streamer','admin') AND lower(name)=$1"
	if _, err := uuid.Parse(key); err == nil && len(key) == 36 {
		query = "SELECT id,lower(name) FROM users WHERE role IN ('streamer','admin') AND id=$1"
	}
	err := h.DB.QueryRow(ctx, query, key).Scan(&owner, &name)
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
	if r.Pattern == readPoll {
		var user string
		if u != nil {
			user = u.ID
		}
		p, err := latest(ctx, h.DB, owner, user)
		if err != nil {
			internal()
			return
		}
		_ = response.WriteJSON(w, 200, p)
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	d.DisallowUnknownFields()
	// question stays empty for a vote, so the channel's history lists only polls that started.
	var question string
	if r.Pattern == votePoll {
		var v vote
		if d.Decode(&v) != nil || d.Decode(new(any)) != io.EOF || v.Request == uuid.Nil || v.Poll == uuid.Nil {
			fail(400, "Invalid vote.")
			return
		}
		err = cast(ctx, h.DB, owner, u.ID, v)
	} else {
		ok, e := auth.CanModerate(ctx, h.DB, u.ID, owner)
		if e != nil {
			internal()
			return
		}
		if !ok {
			fail(403, "Only the channel owner or a moderator can start a poll.")
			return
		}
		if r.Pattern == checkAccess {
			w.WriteHeader(204)
			return
		}
		var s start
		if d.Decode(&s) != nil || d.Decode(new(any)) != io.EOF || !s.valid() {
			fail(400, "Enter a question, 2–5 distinct choices, 5–3600 seconds and a non-negative price.")
			return
		}
		err = create(ctx, h.DB, owner, s)
		question = s.Question
		if err == nil && h.Audit != nil {
			action := chat.Action{
				Event:       chat.Event{Type: "poll", Channel: "chat:" + name + ".hang", AtMS: time.Now().UnixMilli()},
				ModeratorID: u.ID, Moderator: u.Name, Note: s.Question,
			}
			if e := h.Audit(ctx, action); e != nil {
				log.Print("poll audit failed")
			}
		}
	}
	switch err {
	case nil:
		if h.Notify != nil {
			h.Notify(name, "poll")
		}
		if h.Publish != nil {
			h.Publish(owner, "poll", question)
		}
		w.WriteHeader(204)
	case errActive, errClosed, errFree, errExtra, points.ErrInsufficient:
		fail(409, err.Error())
	case errChoice:
		fail(400, err.Error())
	default:
		internal()
	}
}
