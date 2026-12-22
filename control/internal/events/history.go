package events

import (
	"context"
	"embed"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/database"
	"github.com/pressly/goose/v3/lock"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

const (
	// Keep is how long the history holds an event.
	Keep     = 90 * 24 * time.Hour
	pageSize = 50
)

//go:embed migrations/*.sql
var migrations embed.FS

// Migrate brings the history table up to date. It has its own version table and
// refers to the account tables, so it runs after auth.Migrate.
func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return err
	}
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return err
	}
	store, err := database.NewStore(database.DialectPostgres, "events_db_version")
	if err != nil {
		return err
	}
	db := stdlib.OpenDBFromPool(pool)
	defer func() { _ = db.Close() }()
	provider, err := goose.NewProvider("", db, files, goose.WithStore(store), goose.WithSessionLocker(locker))
	if err != nil {
		return err
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("migrate events: %w", err)
	}
	return nil
}

// Record stores each published event under its channel; give it to New. A
// value the server left out, such as the name of a follower who hid it, stays
// out. A failed write is logged and does not hold back the live event.
func Record(db *pgxpool.Pool) func(owner string, e Event) {
	return func(owner string, e Event) {
		// DeckFeed repeats an invalidation for helpers. It is not a channel.
		if uuid.Validate(owner) != nil {
			return
		}
		// A poll event without its question is a vote: it only tells overlays to
		// read the tally again, and would bury the history.
		if e.Type == "poll" && e.Value == "" {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if _, err := db.Exec(ctx, "INSERT INTO channel_events(id, channel_id, at, type, value) VALUES($1, $2, $3, $4, $5)",
			e.ID, owner, time.UnixMicro(e.At), e.Type, e.Value); err != nil {
			log.Printf("channel event history: %v", err)
		}
	}
}

// Prune removes events older than Keep.
func Prune(ctx context.Context, db *pgxpool.Pool) error {
	_, err := db.Exec(ctx, "DELETE FROM channel_events WHERE at < $1", time.Now().Add(-Keep))
	return err
}

// channelOwner returns the signed-in streamer or admin, or nil after refusing
// the request. user returns the account signed in on it, or nil.
func channelOwner(w http.ResponseWriter, r *http.Request, user func(*http.Request) (*auth.User, error)) *auth.User {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, message string) {
		_ = response.WriteJSON(w, status, map[string]string{"error": message})
	}
	u, err := user(r)
	switch {
	case err != nil:
		failed(w, err)
	case u == nil:
		fail(http.StatusUnauthorized, "sign in first")
	case u.Role != auth.Streamer && u.Role != auth.Admin:
		fail(http.StatusForbidden, "only a streamer has a channel history")
	default:
		return u
	}
	return nil
}

func failed(w http.ResponseWriter, err error) {
	log.Printf("channel event history: %v", err)
	_ = response.WriteJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not read events"})
}

// read returns a page of a channel's history, newest first. Without types, every
// type is listed.
func read(ctx context.Context, db *pgxpool.Pool, channel string, before *time.Time, types []string) ([]Event, error) {
	rows, err := db.Query(ctx, `SELECT id, at, type, value FROM channel_events
		WHERE channel_id = $1 AND ($2::timestamptz IS NULL OR at < $2) AND (coalesce(cardinality($3::text[]), 0) = 0 OR type = ANY($3))
		ORDER BY at DESC LIMIT $4`, channel, before, types, pageSize)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Event, error) {
		var e Event
		var at time.Time
		err := row.Scan(&e.ID, &at, &e.Type, &e.Value)
		e.At = at.UnixMicro()
		return e, err
	})
	if list == nil {
		list = []Event{}
	}
	return list, err
}

// Routes adds the history of the signed-in streamer's own channel. user returns
// the account signed in on the request, or nil.
func Routes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) {
	awayRoutes(mux, db, user)
	mux.HandleFunc("GET /api/channel/events", func(w http.ResponseWriter, r *http.Request) {
		u := channelOwner(w, r, user)
		if u == nil {
			return
		}
		var before *time.Time
		if s := r.URL.Query().Get("before"); s != "" {
			micros, err := strconv.ParseInt(s, 10, 64)
			if err != nil || micros <= 0 {
				_ = response.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "before is the at of an event"})
				return
			}
			t := time.UnixMicro(micros)
			before = &t
		}
		// type may repeat.
		types := slices.DeleteFunc(r.URL.Query()["type"], func(t string) bool { return t == "" })
		list, err := read(r.Context(), db, u.ID, before, types)
		if err != nil {
			failed(w, err)
			return
		}
		_ = response.WriteJSON(w, http.StatusOK, map[string][]Event{"events": list})
	})
}
