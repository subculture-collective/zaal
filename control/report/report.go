// Package report takes viewers' reports of a channel, a past broadcast, a clip, a chat
// message or a chatter and shows the open ones to moderators. See control/README.md.
package report

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"math"
	"mime"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/database"
	"github.com/pressly/goose/v3/lock"
	"github.com/subculture-collective/zaal/control/internal/response"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/ratelimit"
	"github.com/subculture-collective/zaal/control/session"
)

const (
	// Target types. Another one adds a constant and a case in checkTarget; the
	// table needs no change.
	TargetChannel   = "channel"
	TargetBroadcast = "broadcast"
	TargetClip      = "clip"
	// TargetChatMessage is "<channel>/<message id>", TargetChatUser
	// "<channel>/<account id>"; both carry what the reporter saw (ChatEvidence).
	TargetChatMessage = "chat_message"
	TargetChatUser    = "chat_user"

	// HideThreshold is how many viewers must have an open report of a clip for
	// it to be hidden until moderators have reviewed it.
	HideThreshold = 3

	// MaxNote is the longest note, in characters; ListLimit how many open
	// reports the list shows.
	MaxNote   = 500
	ListLimit = 200

	// MaxChatText is the longest chat message the chat service takes, in characters.
	MaxChatText = 500
)

// Reasons is what a report may give as its reason, in the order the page lists them.
var Reasons = []string{"spam", "harassment", "hate", "sexual", "violence", "self_harm", "other"}

var (
	recordingPattern = regexp.MustCompile(`^[0-9]{8}T[0-9]{6}(\.[0-9]{1,9})?Z$`)
	clipPattern      = regexp.MustCompile(`^[A-Za-z0-9_-]{12}$`)
	messagePattern   = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

//go:embed migrations/*.sql
var migrations embed.FS

// Migrate brings the report table up to date. It has its own version table and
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
	store, err := database.NewStore(database.DialectPostgres, "report_db_version")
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
		return fmt.Errorf("migrate report: %w", err)
	}
	return nil
}

// Handler serves the report endpoints.
type Handler struct {
	RecordChat func(context.Context, string, string, string, string) error
	db         *pgxpool.Pool
	// user returns the user signed in on the request, or nil.
	user  func(*http.Request) (*auth.User, error)
	limit *ratelimit.Limiter
	now   func() time.Time
}

// New keeps reports in db.
func New(db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) *Handler {
	return &Handler{
		db:   db,
		user: user,
		// Five reports at once, then one every 2 minutes, per user.
		limit: ratelimit.New(2*time.Minute, 5),
		now:   time.Now,
	}
}

// Routes adds the endpoints to mux.
func (h *Handler) Routes(mux *http.ServeMux) {
	// Sending a report changes state, so it refuses requests from other sites.
	protect := http.NewCrossOriginProtection()
	mux.Handle("POST /api/reports", protect.Handler(http.HandlerFunc(h.create)))
	mux.HandleFunc("GET /api/reports", h.list)
}

type httpError struct {
	status  int
	message string
}

func (e *httpError) Error() string { return e.message }

func (h *Handler) fail(w http.ResponseWriter, err error) {
	if e, ok := errors.AsType[*httpError](err); ok {
		writeJSON(w, e.status, map[string]string{"error": e.message})
		return
	}
	log.Printf("report: %v", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "something went wrong; try again"})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Cache-Control", "no-store")
	_ = response.WriteJSON(w, status, body)
}

type request struct {
	TargetType string `json:"target_type"`
	TargetID   string `json:"target_id"`
	Reason     string `json:"reason"`
	Note       string `json:"note"`
	// Chat is what the reporter saw, for a chat message: the sender's account, the text and the
	// time the chat service received it, in Unix milliseconds. The chat service is a separate
	// program, so controld cannot look the message up; it keeps what it is told.
	Chat *chatRequest `json:"chat"`
}

type chatRequest struct {
	UserID   string `json:"user_id"`
	Text     string `json:"text"`
	SentAtMs int64  `json:"sent_at_ms"`
}

// ChatEvidence is what a report of a chat message or a chatter keeps. The sender's name is read
// from their account, not taken from the request.
type ChatEvidence struct {
	Channel string `json:"channel"`
	UserID  string `json:"user_id"`
	User    string `json:"user"`
	// Text and SentAt are set for a message only.
	Text   string     `json:"text,omitempty"`
	SentAt *time.Time `json:"sent_at,omitempty"`
}

// checkTarget decides whether the request names a thing that can be reported,
// and returns its id as stored, with what a chat report keeps.
func (h *Handler) checkTarget(ctx context.Context, req request, reporter *auth.User) (string, *ChatEvidence, error) {
	if req.TargetType == TargetChatMessage || req.TargetType == TargetChatUser {
		return h.checkChat(ctx, req, reporter)
	}
	id, err := h.checkPlainTarget(ctx, req)
	return id, nil, err
}

func (h *Handler) checkPlainTarget(ctx context.Context, req request) (string, error) {
	switch req.TargetType {
	case TargetChannel:
		name := strings.ToLower(req.TargetID)
		if !channelname.Valid(name) {
			return "", &httpError{http.StatusNotFound, "no such channel"}
		}
		var exists bool
		err := h.db.QueryRow(ctx,
			"SELECT EXISTS (SELECT 1 FROM users WHERE lower(name) = $1 AND role IN ('streamer', 'admin'))", name).Scan(&exists)
		if err != nil {
			return "", err
		}
		if !exists {
			return "", &httpError{http.StatusNotFound, "no such channel"}
		}
		return name, nil
	case TargetBroadcast:
		// The recording is not looked up: it lives in the bucket, and a made-up
		// one only gives moderators a report they cannot open.
		stream, recording, ok := strings.Cut(req.TargetID, "/")
		if !ok || !session.ValidBroadcast(stream) || !recordingPattern.MatchString(recording) {
			return "", &httpError{http.StatusBadRequest, "target_id: need a stream and a recording, such as alice.hang/20260101T120000Z"}
		}
		return req.TargetID, nil
	case TargetClip:
		// The clip must exist, so a made-up id gives moderators nothing to open.
		var exists bool
		if clipPattern.MatchString(req.TargetID) {
			err := h.db.QueryRow(ctx, "SELECT EXISTS (SELECT 1 FROM clips WHERE id = $1 AND gone_at IS NULL)", req.TargetID).Scan(&exists)
			if err != nil {
				return "", err
			}
		}
		if !exists {
			return "", &httpError{http.StatusNotFound, "no such clip"}
		}
		return req.TargetID, nil
	}
	return "", &httpError{http.StatusBadRequest, "target_type: need channel, broadcast, clip, chat_message or chat_user"}
}

// checkChat reads a report of a chat message or of a chatter.
func (h *Handler) checkChat(ctx context.Context, req request, reporter *auth.User) (string, *ChatEvidence, error) {
	channel, rest, ok := strings.Cut(req.TargetID, "/")
	if !ok || !session.ValidBroadcast(channel) {
		return "", nil, &httpError{http.StatusBadRequest, "target_id: need a channel and an id, such as alice.hang/<id>"}
	}
	evidence := &ChatEvidence{Channel: channel}
	if req.TargetType == TargetChatUser {
		evidence.UserID = rest
	} else {
		if !messagePattern.MatchString(rest) {
			return "", nil, &httpError{http.StatusBadRequest, "target_id: need a channel and a message id, such as alice.hang/<id>"}
		}
		c := req.Chat
		if c == nil || c.Text == "" || utf8.RuneCountInString(c.Text) > MaxChatText || c.SentAtMs <= 0 {
			return "", nil, &httpError{http.StatusBadRequest, fmt.Sprintf("chat: need user_id, text (1 to %d characters) and sent_at_ms", MaxChatText)}
		}
		evidence.UserID, evidence.Text = c.UserID, c.Text
		sent := time.UnixMilli(c.SentAtMs).UTC()
		evidence.SentAt = &sent
	}
	if _, err := uuid.Parse(evidence.UserID); err != nil {
		return "", nil, &httpError{http.StatusBadRequest, "need the sender's account id"}
	}
	evidence.UserID = strings.ToLower(evidence.UserID)
	if evidence.UserID == reporter.ID {
		return "", nil, &httpError{http.StatusBadRequest, "you cannot report yourself"}
	}
	err := h.db.QueryRow(ctx, "SELECT name FROM users WHERE id = $1", evidence.UserID).Scan(&evidence.User)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, &httpError{http.StatusNotFound, "no such user"}
	}
	if err != nil {
		return "", nil, err
	}
	return channel + "/" + rest, evidence, nil
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	u, err := h.user(r)
	if err != nil {
		h.fail(w, err)
		return
	}
	if u == nil {
		h.fail(w, &httpError{http.StatusUnauthorized, "sign in first"})
		return
	}
	if mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType != "application/json" {
		h.fail(w, &httpError{http.StatusUnsupportedMediaType, "send application/json"})
		return
	}
	var req request
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&req); err != nil {
		h.fail(w, &httpError{http.StatusBadRequest, "invalid JSON body"})
		return
	}
	if !slices.Contains(Reasons, req.Reason) {
		h.fail(w, &httpError{http.StatusBadRequest, "reason: need one of " + strings.Join(Reasons, ", ")})
		return
	}
	req.Note = strings.TrimSpace(req.Note)
	if utf8.RuneCountInString(req.Note) > MaxNote {
		h.fail(w, &httpError{http.StatusBadRequest, fmt.Sprintf("note: at most %d characters", MaxNote)})
		return
	}
	target, chat, err := h.checkTarget(r.Context(), req, u)
	if err != nil {
		h.fail(w, err)
		return
	}
	if ok, wait := h.limit.Allow(u.ID, h.now()); !ok {
		seconds := int(math.Ceil(wait.Seconds()))
		w.Header().Set("Retry-After", fmt.Sprint(seconds))
		h.fail(w, &httpError{http.StatusTooManyRequests, fmt.Sprintf("too many reports; wait %d s", seconds)})
		return
	}
	// A repeat of a report still open is accepted and dropped. The answer is
	// the same either way: it never says what became of a report.
	inserted, err := h.db.Exec(r.Context(),
		`INSERT INTO reports (reporter_id, target_type, target_id, reason, note, chat) VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (reporter_id, target_type, target_id) WHERE status = 'open' DO NOTHING`,
		u.ID, req.TargetType, target, req.Reason, req.Note, chat)
	if err != nil {
		h.fail(w, err)
		return
	}
	if chat != nil && inserted.RowsAffected() == 1 && h.RecordChat != nil {
		if err := h.RecordChat(r.Context(), chat.Channel, chat.UserID, chat.User, req.Reason); err != nil {
			log.Printf("report: could not audit chat report: %v", err)
		}
	}
	if req.TargetType == TargetClip {
		// Hidden until moderators have reviewed it; the answer to the reporter is unchanged.
		_, err = h.db.Exec(r.Context(),
			`UPDATE clips SET hidden_at = $2 WHERE id = $1 AND hidden_at IS NULL AND
			 (SELECT count(*) FROM reports WHERE target_type = 'clip' AND target_id = $1 AND status = 'open') >= $3`,
			target, h.now(), HideThreshold)
		if err != nil {
			h.fail(w, err)
			return
		}
	}
	log.Printf("report: user %s reported %s %s: %s", u.ID, req.TargetType, target, req.Reason)
	writeJSON(w, http.StatusAccepted, map[string]string{"status": "received"})
}

// Report is one report as moderators see it.
type Report struct {
	ID         int64     `json:"id"`
	Reporter   string    `json:"reporter"`
	TargetType string    `json:"target_type"`
	TargetID   string    `json:"target_id"`
	Reason     string    `json:"reason"`
	Note       string    `json:"note"`
	CreatedAt  time.Time `json:"created_at"`
	// Chat is what a report of a chat message or a chatter kept; absent for other reports.
	Chat *ChatEvidence `json:"chat,omitempty"`
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	u, err := h.user(r)
	switch {
	case err != nil:
		h.fail(w, err)
		return
	case u == nil:
		h.fail(w, &httpError{http.StatusUnauthorized, "sign in first"})
		return
	case u.Role != auth.Moderator && u.Role != auth.Admin:
		h.fail(w, &httpError{http.StatusForbidden, "only moderators and admins may read reports"})
		return
	}
	rows, err := h.db.Query(r.Context(),
		`SELECT r.id, u.name, r.target_type, r.target_id, r.reason, r.note, r.created_at, r.chat
		 FROM reports r JOIN users u ON u.id = r.reporter_id
		 WHERE r.status = 'open' ORDER BY r.created_at DESC, r.id DESC LIMIT $1`, ListLimit)
	if err != nil {
		h.fail(w, err)
		return
	}
	reports, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Report])
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"reports": reports})
}
