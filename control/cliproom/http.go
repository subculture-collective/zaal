package cliproom

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/response"
)

func Routes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error), cards *Cards, publish events.Publish, audit func(context.Context, chat.Action) error) {
	serve := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
		internal := func(err error) { log.Printf("clip room: %v", err); fail(500, "could not access the clip room") }
		u, err := user(r)
		if err != nil {
			internal(err)
			return
		}
		if u == nil {
			fail(401, "sign in first")
			return
		}
		if u.Role != auth.Streamer && u.Role != auth.Admin {
			fail(403, "channel owner required")
			return
		}
		if r.URL.Path == "/api/me/cliproom/items" {
			var c change
			if r.Method == "POST" {
				d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
				d.DisallowUnknownFields()
				if d.Decode(&c) != nil || d.Decode(new(any)) != io.EOF || c.ID <= 0 || c.Action == "" {
					fail(400, invalidAction.Error())
					return
				}
			}
			ctx := r.Context()
			var items []item
			err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
				if c.ID != 0 {
					if err := review(ctx, tx, u, c, audit); err != nil {
						return err
					}
				}
				var err error
				items, err = list(ctx, tx, u.ID)
				return err
			})
			switch {
			case errors.Is(err, auditUnavailable):
				fail(503, auditUnavailable.Error())
			case errors.Is(err, stale):
				fail(409, stale.Error())
			case errors.Is(err, invalidAction):
				fail(400, invalidAction.Error())
			case err != nil:
				internal(err)
			default:
				if publish != nil && (c.Action == "play" || c.Action == "skip") {
					publish(u.ID, "cliproom.changed", "")
				}
				for j := range items {
					items[j].card = cards.lookup(items[j].URL)
				}
				_ = response.WriteJSON(w, 200, items)
			}
			return
		}
		var update struct {
			Open      *bool      `json:"open"`
			EndsAt    *time.Time `json:"ends_at"`
			Automatic *bool      `json:"automatic"`
		}
		var opened *time.Time
		if r.Method == "PUT" {
			d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
			d.DisallowUnknownFields()
			if d.Decode(&update) != nil || d.Decode(new(any)) != io.EOF || update.Open == nil {
				fail(400, "invalid clip room settings")
				return
			}
			now := time.Now().Truncate(time.Millisecond)
			if update.EndsAt != nil && (!*update.Open || !update.EndsAt.After(now)) {
				fail(400, "choose a future end time for the open room")
				return
			}
			if *update.Open {
				opened = &now
			}
		}
		ctx := r.Context()
		var result window
		err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			if update.Open != nil {
				if err := setWindow(ctx, tx, u.ID, opened, update.EndsAt, update.Automatic); err != nil {
					return err
				}
			}
			var err error
			result, err = current(ctx, tx, u.ID, nil)
			return err
		})
		if err != nil {
			internal(err)
			return
		}
		_ = response.WriteJSON(w, 200, result)
	})
	protected := http.NewCrossOriginProtection().Handler(serve)
	mux.Handle("GET /api/me/cliproom/items", protected)
	mux.Handle("POST /api/me/cliproom/items", protected)
	mux.Handle("GET /api/me/cliproom", protected)
	mux.Handle("PUT /api/me/cliproom", protected)
}
