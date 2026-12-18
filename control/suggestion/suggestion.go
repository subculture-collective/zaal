package suggestion

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/ratelimit"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type handler struct {
	db    *pgxpool.Pool
	user  func(*http.Request) (*auth.User, error)
	audit func(context.Context, chat.Action) error
	posts *ratelimit.Limiter
}

// Routes adds a public board and signed-in actions. Removals require a live audit writer.
func Routes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error), audit func(context.Context, chat.Action) error) {
	h := handler{db, user, audit, ratelimit.New(time.Minute, 3)}
	guard := http.NewCrossOriginProtection()
	const path = "/api/channels/{channel}/suggestions"
	mux.HandleFunc("GET "+path, h.serve)
	for _, route := range []string{"POST " + path, "PUT " + path + "/{id}/vote", "PATCH " + path + "/{id}", "DELETE " + path + "/{id}"} {
		mux.Handle(route, guard.Handler(http.HandlerFunc(h.serve)))
	}
}

type item struct {
	ID     string `json:"id"`
	Body   string `json:"body"`
	Status string `json:"status"`
	Note   string `json:"note"`
	Votes  int    `json:"votes"`
	Voted  bool   `json:"voted"`
}

func (h handler) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	ctx := r.Context()
	var owner string
	name := strings.ToLower(r.PathValue("channel"))
	err := h.db.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", name).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		w.WriteHeader(500)
		return
	}
	user, err := h.user(r)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	var actor string
	if user != nil {
		actor = user.ID
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		h.list(w, r, owner, actor)
		return
	}
	if user == nil {
		w.WriteHeader(401)
		return
	}
	var id uuid.UUID
	if r.Method != http.MethodPost {
		id, err = uuid.Parse(r.PathValue("id"))
		if err != nil {
			w.WriteHeader(400)
			return
		}
	}
	switch r.Method {
	case http.MethodPost:
		var in struct{ Body string }
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in) != nil || !valid(in.Body) {
			w.WriteHeader(400)
			return
		}
		if ok, _ := h.posts.Allow(actor, time.Now()); !ok {
			w.WriteHeader(429)
			return
		}
		_, err = h.db.Exec(ctx, "INSERT INTO suggestions(channel_id,author_id,body) VALUES($1,$2,$3)", owner, actor, strings.TrimSpace(in.Body))
	case http.MethodPut:
		// Lock the suggestion against deletion while checking its channel and voting.
		var found bool
		err = h.db.QueryRow(ctx, `WITH target AS (
   SELECT id FROM suggestions WHERE channel_id=$1 AND id=$2 FOR KEY SHARE
  ), vote AS (
   INSERT INTO suggestion_votes SELECT id,$3 FROM target ON CONFLICT DO NOTHING
  ) SELECT EXISTS(SELECT FROM target)`, owner, id, actor).Scan(&found)
		if err == nil && !found {
			http.NotFound(w, r)
			return
		}
	case http.MethodPatch:
		if actor != owner {
			w.WriteHeader(403)
			return
		}
		var in struct{ Status, Note string }
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&in) != nil || !valid(in.Note) || (in.Status != "planned" && in.Status != "done" && in.Status != "declined") {
			w.WriteHeader(400)
			return
		}
		result, e := h.db.Exec(ctx, "UPDATE suggestions SET status=$3,note=$4 WHERE channel_id=$1 AND id=$2", owner, id, in.Status, strings.TrimSpace(in.Note))
		if e == nil && result.RowsAffected() == 0 {
			http.NotFound(w, r)
			return
		}
		err = e
	case http.MethodDelete:
		allowed, e := auth.CanModerate(ctx, h.db, actor, owner)
		if e != nil {
			w.WriteHeader(500)
			return
		}
		if !allowed {
			w.WriteHeader(403)
			return
		}
		if h.audit == nil {
			w.WriteHeader(503)
			return
		}
		err = pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
			var author string
			if e := tx.QueryRow(ctx, "DELETE FROM suggestions WHERE channel_id=$1 AND id=$2 RETURNING author_id", owner, id).Scan(&author); e != nil {
				return e
			}
			return h.audit(ctx, chat.Action{
				Event: chat.Event{
					Type: "removeSuggestion", ID: id.String(), UserID: author,
					Channel: "chat:" + auth.Broadcast(name), AtMS: time.Now().UnixMilli(),
				},
				ModeratorID: actor, Moderator: user.Name,
			})
		})
		if errors.Is(err, pgx.ErrNoRows) {
			http.NotFound(w, r)
			return
		}
	}
	if err != nil {
		w.WriteHeader(500)
		return
	}
	w.WriteHeader(204)
}

func valid(text string) bool {
	return strings.TrimSpace(text) != "" && utf8.RuneCountInString(text) <= 500 && !strings.ContainsRune(text, 0)
}

func (h handler) list(w http.ResponseWriter, r *http.Request, owner, actor string) {
	ctx := r.Context()
	allowed, err := auth.CanModerate(ctx, h.db, actor, owner)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	rows, err := h.db.Query(ctx, `SELECT s.id,s.body,s.status,s.note,count(v.voter_id),
  coalesce(bool_or(v.voter_id=nullif($2,'')::uuid),false)
  FROM suggestions s LEFT JOIN suggestion_votes v ON v.suggestion_id=s.id
  WHERE s.channel_id=$1 GROUP BY s.id ORDER BY s.created_at DESC`, owner, actor)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[item])
	if err != nil {
		w.WriteHeader(500)
		return
	}
	_ = response.WriteJSON(w, 200, map[string]any{"items": items, "signedIn": actor != "", "owner": actor == owner, "moderator": allowed})
}
