// Package streamctl applies producer desk commands to the current Stage mix.
package streamctl

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/emote"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// Handler checks live grants on each request.
type Handler struct {
	DB      *pgxpool.Pool
	Store   emote.Store
	User    func(*http.Request) (*auth.User, error)
	Publish events.Publish
	Audit   func(context.Context, chat.Action) error
}

// Routes adds the desk command endpoint.
func (h Handler) Routes(m *http.ServeMux) {
	protect := http.NewCrossOriginProtection()
	m.Handle("POST /api/channels/{channel}/commands", protect.Handler(http.HandlerFunc(h.send)))
	m.Handle("GET /api/channels/{channel}/media", protect.Handler(http.HandlerFunc(h.library)))
	m.Handle("PUT /api/channels/{channel}/media", protect.Handler(http.HandlerFunc(h.library)))
	m.HandleFunc("GET /api/media/{file}", h.serveMedia)
	for _, pattern := range []string{"GET /api/channels/{channel}/mix-rules", "POST /api/channels/{channel}/mix-rules", "PUT /api/channels/{channel}/mix-rules/{id}"} {
		m.Handle(pattern, protect.Handler(http.HandlerFunc(h.rules)))
	}
}

type command struct {
	Action string `json:"action"`
	Value  string `json:"value"`
}

func (h Handler) authorize(w http.ResponseWriter, r *http.Request) (*auth.User, string, bool) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, reason string) { _ = response.WriteJSON(w, status, map[string]string{"error": reason}) }
	internal := func(err error) { log.Printf("mix command: %v", err); fail(500, "Could not save the mix command.") }
	ctx := r.Context()
	u, err := h.User(r)
	if err != nil {
		internal(err)
		return nil, "", false
	}
	if u == nil {
		fail(401, "Sign in first.")
		return nil, "", false
	}
	name := r.PathValue("channel")
	if !channelname.Valid(name) {
		fail(400, "Enter a channel name.")
		return nil, "", false
	}
	var owner string
	err = h.DB.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", name).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(404, "Channel not found.")
		return nil, "", false
	}
	if err != nil {
		internal(err)
		return nil, "", false
	}
	allowed, err := auth.CanModerate(ctx, h.DB, u.ID, owner)
	if err != nil {
		internal(err)
		return nil, "", false
	}
	if !allowed {
		fail(403, "Only the channel owner and moderators can send commands.")
		return nil, "", false
	}
	return u, owner, true
}

func (h Handler) send(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, reason string) { _ = response.WriteJSON(w, status, map[string]string{"error": reason}) }
	internal := func(err error) { log.Printf("mix command: %v", err); fail(500, "Could not save the mix command.") }
	ctx := r.Context()
	u, owner, ok := h.authorize(w, r)
	if !ok {
		return
	}
	name := r.PathValue("channel")
	var c command
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	dec.DisallowUnknownFields()
	if dec.Decode(&c) != nil || dec.Decode(&struct{}{}) != io.EOF {
		fail(400, "Send one action and value.")
		return
	}
	tx, err := h.DB.Begin(ctx)
	if err != nil {
		internal(err)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	id, reason, err := h.execute(ctx, tx, u, owner, name, c)
	if err != nil {
		internal(err)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		internal(err)
		return
	}
	if reason != "" {
		fail(422, reason)
		return
	}
	h.Publish(owner, "mix.changed", c.Action)
	_ = response.WriteJSON(w, 200, map[string]any{"id": id, "status": "done"})
}

// execute records the command and its result in the caller's transaction.
// A rule has no human actor. Only the owner can configure it.
func (h Handler) execute(ctx context.Context, tx pgx.Tx, u *auth.User, owner, name string, c command) (int64, string, error) {
	var actor any
	if u != nil {
		actor = u.ID
	}
	var id int64
	err := tx.QueryRow(ctx, `INSERT INTO streamctl_commands(channel_id,actor_id,action,value)
 VALUES($1,$2,$3,$4) RETURNING id`, owner, actor, c.Action, c.Value).Scan(&id)
	if err != nil {
		return 0, "", err
	}
	reason := ""
	if h.Publish == nil {
		reason = "Channel events are unavailable."
	} else if u != nil && u.ID != owner {
		action := chat.Action{ModeratorID: u.ID, Moderator: u.Name, Event: chat.Event{Channel: "chat:" + auth.Broadcast(name), Type: "mix", AtMS: time.Now().UnixMilli()}, Phrase: c.Action + " " + c.Value}
		if h.Audit == nil || h.Audit(ctx, action) != nil {
			reason = "Moderator audit is unavailable."
		}
	}
	if reason == "" {
		reason, err = c.apply(ctx, tx, owner, name)
		if err != nil {
			return 0, "", err
		}
	}
	status := "done"
	if reason != "" {
		status = "failed"
	}
	if _, err = tx.Exec(ctx, "UPDATE streamctl_commands SET status=$2, reason=$3 WHERE id=$1", id, status, reason); err != nil {
		return 0, "", err
	}
	return id, reason, nil
}

// Change only the requested keys. Concurrent commands must not undo one another.
func (c command) apply(ctx context.Context, tx pgx.Tx, owner, name string) (string, error) {
	var err error
	switch c.Action {
	case "scene":
		switch c.Value {
		case "live":
			_, err = tx.Exec(ctx, "UPDATE users SET presentation='{}' WHERE id=$1", owner)
		case "starting", "brb", "ending":
			_, err = tx.Exec(ctx, `UPDATE users SET presentation=presentation || jsonb_build_object('screen',$2::text),
 mix_layers=mix_layers || '{"scenes":true}' WHERE id=$1`, owner, c.Value)
		default:
			return "Choose a presentation scene.", nil
		}
	case "show", "hide":
		switch c.Value {
		case "names", "ticker", "alerts", "scenes":
			_, err = tx.Exec(ctx, `UPDATE users SET mix_layers=mix_layers || jsonb_build_object($2::text,$3::boolean) WHERE id=$1`, owner, c.Value, c.Action == "show")
		default:
			return "Choose a mix layer.", nil
		}
	case "play":
		var url string
		if strings.Contains(c.Value, ".") {
			err = tx.QueryRow(ctx, `SELECT '/api/media/' || file FROM streamctl_media WHERE channel_id=$1 AND file=$2 FOR SHARE`, owner, c.Value).Scan(&url)
		} else {
			err = tx.QueryRow(ctx, `SELECT '/api/emotes/' || $3::text || '/' || file FROM emotes WHERE user_id=$1 AND code=$2 FOR SHARE`, owner, c.Value, name).Scan(&url)
		}
		if errors.Is(err, pgx.ErrNoRows) {
			return "Choose an existing channel media item or emote.", nil
		}
		if err != nil {
			return "", err
		}
		_, err = tx.Exec(ctx, `UPDATE users SET mix_layers=mix_layers || jsonb_build_object('media',$2::text) WHERE id=$1`, owner, url)
	case "remove":
		_, err = tx.Exec(ctx, "UPDATE users SET mix_layers=mix_layers - 'media' WHERE id=$1", owner)
	default:
		return "Unknown mix command.", nil
	}
	return "", err
}
