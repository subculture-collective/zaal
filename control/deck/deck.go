// Package deck manages the channel's link deck and its production team.
package deck

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/database"
	"github.com/pressly/goose/v3/lock"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/response"
)

//go:embed question_migrations/*.sql
//go:embed related/*.sql
//go:embed migrations/*.sql shelf_migrations/*.sql quick_add_migrations/*.sql
//go:embed notes_migrations/*.sql
var migrations embed.FS

func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	if err := migrate(ctx, pool, "migrations", "deck_db_version"); err != nil {
		return err
	}
	if err := migrate(ctx, pool, "question_migrations", "deck_question_db_version"); err != nil {
		return err
	}
	if err := migrate(ctx, pool, "related", "deck_reports_db_version"); err != nil {
		return err
	}
	if err := migrate(ctx, pool, "shelf_migrations", "deck_shelf_db_version"); err != nil {
		return err
	}
	if err := migrate(ctx, pool, "quick_add_migrations", "deck_quick_add_db_version"); err != nil {
		return err
	}
	return migrate(ctx, pool, "notes_migrations", "deck_notes_db_version")
}

func migrate(ctx context.Context, pool *pgxpool.Pool, dir, table string) error {
	files, err := fs.Sub(migrations, dir)
	if err != nil {
		return err
	}
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return err
	}
	store, err := database.NewStore(database.DialectPostgres, table)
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
		return fmt.Errorf("migrate deck: %w", err)
	}
	return nil
}

type Settings struct {
	Enabled         bool   `json:"enabled"`
	Command         string `json:"command"`
	FollowersOnly   bool   `json:"followers_only"`
	AllowDuplicates bool   `json:"allow_duplicates"`
	ChapterOnOpen   bool   `json:"chapter_on_open"`
}

type Powers struct {
	Triage     bool `json:"can_triage"`
	NowPlaying bool `json:"can_set_now_playing"`
	Curate     bool `json:"can_curate"`
}

type helper struct {
	Name string `json:"name"`
	Powers
}

// HelperPowers is independent of chat roles. Missing grants confer no powers.
func HelperPowers(ctx context.Context, db *pgxpool.Pool, channelID, userID string) (Powers, error) {
	var p Powers
	err := db.QueryRow(ctx, `SELECT can_triage,can_set_now_playing,can_curate FROM deck_helpers
 WHERE channel_id=$1 AND user_id=$2`, channelID, userID).Scan(&p.Triage, &p.NowPlaying, &p.Curate)
	if errors.Is(err, pgx.ErrNoRows) {
		return Powers{}, nil
	}
	return p, err
}

type Handler struct {
	budget      *aiBudget
	notes       *showNotes
	db          *pgxpool.Pool
	user        func(*http.Request) (*auth.User, error)
	Search      Searcher
	Publish     events.Publish
	TokenSecret []byte
	Audit       func(context.Context, chat.Action) error
	Announce    func(context.Context, intake.BotReply) error
}

func New(db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) *Handler {
	return &Handler{db: db, user: user}
}

func (h *Handler) Routes(mux *http.ServeMux) {
	protect := http.NewCrossOriginProtection()
	h.shelfRoutes(mux, protect)
	mux.Handle("PUT /api/channels/{channel}/deck/questions/{id}", protect.Handler(http.HandlerFunc(h.questionAction)))
	for _, route := range []string{"GET " + quickPath, "POST " + quickPath, "DELETE " + quickPath, "POST " + quickPath + "/add"} {
		mux.Handle(route, protect.Handler(http.HandlerFunc(h.quickAdd)))
	}
	if h.notes != nil {
		for _, path := range []string{"GET /api/channels/{channel}/deck/notes", "PUT /api/me/deck/discord", "DELETE /api/me/deck/discord", "POST /api/channels/{channel}/deck/notes/discord"} {
			mux.Handle(path, protect.Handler(http.HandlerFunc(h.serveNotes)))
		}
	}
	for _, path := range []string{"GET /api/channels/{channel}/deck/ai", "PUT /api/channels/{channel}/deck/ai", "PUT /api/me/deck/ai"} {
		mux.Handle(path, protect.Handler(http.HandlerFunc(h.aiAccess)))
	}
	for _, path := range []string{"GET /api/channels/{channel}/deck", "POST /api/channels/{channel}/deck/token", "POST /api/channels/{channel}/deck/{id}/related", "PUT /api/channels/{channel}/deck/{id}"} {
		mux.Handle(path, protect.Handler(http.HandlerFunc(h.producer)))
	}
	for _, path := range []string{"GET /api/channels/{channel}/triage", "POST /api/channels/{channel}/triage/token", "PUT /api/channels/{channel}/triage/{id}"} {
		mux.Handle(path, protect.Handler(http.HandlerFunc(h.triage)))
	}
	for _, method := range []string{"GET", "PUT"} {
		mux.Handle(method+" /api/channels/{channel}/deck/availability", protect.Handler(http.HandlerFunc(h.availability)))
	}
	for _, path := range []string{"GET /api/me/deck", "PUT /api/me/deck", "PUT /api/me/deck/helpers/{name}", "DELETE /api/me/deck/helpers/{name}"} {
		mux.Handle(path, protect.Handler(http.HandlerFunc(h.serve)))
	}
	mux.HandleFunc("GET /api/me/roles", h.roles)
}

var command = regexp.MustCompile(`^[!?#.$%+~-][a-z0-9-]{1,32}$`)

func (h *Handler) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	internal := func(err error) { log.Printf("deck: %v", err); fail(500, "could not access deck settings") }
	u, err := h.user(r)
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
	ctx := r.Context()
	name := r.PathValue("name")
	var settings Settings
	var p Powers
	if r.Method == "PUT" {
		var body any = &settings
		if name != "" {
			body = &p
		}
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		d.DisallowUnknownFields()
		if d.Decode(body) != nil || d.Decode(new(any)) != io.EOF {
			fail(400, "invalid deck settings")
			return
		}
	}
	switch {
	case name != "":
		if strings.EqualFold(u.Name, name) || (r.Method == "PUT" && p == (Powers{})) {
			fail(400, "choose a helper and at least one permission")
			return
		}
		if h.Audit == nil {
			fail(503, "the chat audit log is unavailable")
			return
		}
		err = h.changeHelper(ctx, u, name, p)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(404, "helper not found")
			return
		}
	case r.Method == "PUT":
		if settings.Command != "" && !command.MatchString(settings.Command) {
			fail(400, "use a prefix and 1–32 lowercase letters, digits or hyphens")
			return
		}
		_, err = h.db.Exec(ctx, `INSERT INTO deck_settings(channel_id,enabled,command,followers_only,allow_duplicates,chapter_on_open)
 VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(channel_id) DO UPDATE SET
 enabled=$2,command=$3,followers_only=$4,allow_duplicates=$5,chapter_on_open=$6`,
			u.ID, settings.Enabled, settings.Command, settings.FollowersOnly, settings.AllowDuplicates, settings.ChapterOnOpen)
	default:
		var granted, enabled bool
		err = h.db.QueryRow(ctx, `SELECT coalesce(s.enabled,false),coalesce(command,'!submit'),coalesce(followers_only,false),
 coalesce(allow_duplicates,false),coalesce(chapter_on_open,false),coalesce(a.enabled,false),coalesce(s.ai_enabled,false)
 FROM users u LEFT JOIN deck_settings s ON s.channel_id=u.id LEFT JOIN channel_ai a ON a.channel_id=u.id WHERE u.id=$1`, u.ID).Scan(
			&settings.Enabled, &settings.Command, &settings.FollowersOnly, &settings.AllowDuplicates, &settings.ChapterOnOpen, &granted, &enabled)
		if err != nil {
			internal(err)
			return
		}
		rows, err := h.db.Query(ctx, `SELECT name,can_triage,can_set_now_playing,can_curate FROM deck_helpers JOIN users ON users.id=user_id WHERE channel_id=$1 ORDER BY lower(name)`, u.ID)
		if err != nil {
			internal(err)
			return
		}
		helpers, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (helper, error) {
			var v helper
			err := row.Scan(&v.Name, &v.Triage, &v.NowPlaying, &v.Curate)
			return v, err
		})
		if err != nil {
			internal(err)
			return
		}
		_ = response.WriteJSON(w, 200, map[string]any{"settings": settings, "helpers": helpers, "ai_granted": granted, "ai_enabled": enabled && granted})
		return
	}
	if err != nil {
		internal(err)
		return
	}
	w.WriteHeader(204)
}

func (h *Handler) changeHelper(ctx context.Context, u *auth.User, name string, p Powers) error {
	tx, err := h.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var id string
	if err := tx.QueryRow(ctx, "SELECT id,name FROM users WHERE lower(name)=lower($1) FOR SHARE", name).Scan(&id, &name); err != nil {
		return err
	}
	action := "deck_grant"
	if p == (Powers{}) {
		action = "deck_remove"
		err = tx.QueryRow(ctx, "DELETE FROM deck_helpers WHERE channel_id=$1 AND user_id=$2 RETURNING user_id", u.ID, id).Scan(&id)
	} else {
		_, err = tx.Exec(ctx, `INSERT INTO deck_helpers(channel_id,user_id,can_triage,can_set_now_playing,can_curate)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(channel_id,user_id) DO UPDATE SET can_triage=$3,can_set_now_playing=$4,can_curate=$5,changed_at=now()`, u.ID, id, p.Triage, p.NowPlaying, p.Curate)
	}
	if err != nil {
		return err
	}
	auditCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	err = h.Audit(auditCtx, chat.Action{Event: chat.Event{Type: action, Channel: "chat:" + auth.Broadcast(u.Name), UserID: id, AtMS: time.Now().UnixMilli()}, ModeratorID: u.ID, Moderator: u.Name, User: name,
		Phrase: fmt.Sprintf("triage=%t, now playing=%t, curate=%t", p.Triage, p.NowPlaying, p.Curate)})
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}
