// Package raid coordinates live viewer handoffs in the directory's controld process.
package raid

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type countdown struct {
	Target string    `json:"target"`
	At     time.Time `json:"at"`
	timer  *time.Timer
}

// Handler keeps one cancellable countdown per streamer.
type Handler struct {
	db      *pgxpool.Pool
	user    func(*http.Request) (*auth.User, error)
	live    func(context.Context) ([]directory.Channel, error)
	publish events.Publish
	mu      sync.Mutex
	pending map[string]*countdown
	recent  map[string]*countdown
}

// New uses the same live reading and event bus as the directory.
func New(db *pgxpool.Pool, user func(*http.Request) (*auth.User, error), live func(context.Context) ([]directory.Channel, error), publish events.Publish) *Handler {
	return &Handler{db: db, user: user, live: live, publish: publish, pending: make(map[string]*countdown), recent: make(map[string]*countdown)}
}

// Routes registers the desk and public watch endpoints.
func (h *Handler) Routes(m *http.ServeMux) {
	protect := http.NewCrossOriginProtection()
	for _, method := range []string{"GET", "POST", "PUT"} {
		m.Handle(method+" /api/channel/raid-log", protect.Handler(h.owner(h.history)))
	}
	for _, route := range []string{"GET /api/channel/raid", "PUT /api/channel/raid/settings/{accept}", "POST /api/channel/raid/{target}", "DELETE /api/channel/raid"} {
		m.Handle(route, protect.Handler(h.owner(h.desk)))
	}
	m.HandleFunc("GET /api/raids/{broadcast}", func(w http.ResponseWriter, r *http.Request) {
		h.mu.Lock()
		latest := h.recent[r.PathValue("broadcast")]
		h.mu.Unlock()
		reply(w, 200, latest)
	})
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Cache-Control", "no-store")
	_ = response.WriteJSON(w, status, body)
}

func (h *Handler) owner(next func(http.ResponseWriter, *http.Request, *auth.User)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		fail := func(status int, msg string) { reply(w, status, map[string]string{"error": msg}) }
		u, err := h.user(r)
		if err != nil {
			fail(500, "could not check account")
			return
		}
		if u == nil || (u.Role != auth.Streamer && u.Role != auth.Admin) {
			fail(403, "sign in as the channel owner")
			return
		}
		next(w, r, u)
	}
}

func (h *Handler) desk(w http.ResponseWriter, r *http.Request, u *auth.User) {
	fail := func(status int, msg string) { reply(w, status, map[string]string{"error": msg}) }
	var err error
	ctx := r.Context()
	switch r.Method {
	case "GET":
		var accept string
		err = h.db.QueryRow(ctx, "SELECT coalesce((SELECT accept FROM raid_settings WHERE channel_id=$1),'all')", u.ID).Scan(&accept)
		if err == nil {
			h.mu.Lock()
			pending := h.pending[u.ID]
			h.mu.Unlock()
			reply(w, 200, map[string]any{"accept": accept, "pending": pending})
			return
		}
	case "PUT":
		accept := r.PathValue("accept")
		if accept != "all" && accept != "none" && accept != "following" {
			fail(400, "unknown raid setting")
			return
		}
		_, err = h.db.Exec(ctx, `INSERT INTO raid_settings(channel_id,accept) VALUES($1,$2)
 ON CONFLICT(channel_id) DO UPDATE SET accept=excluded.accept`, u.ID, accept)
	case "POST":
		target := r.PathValue("target")
		if !channelname.Valid(target) || strings.EqualFold(target, u.Name) {
			fail(400, "pick another channel")
			return
		}
		if h.publish == nil {
			fail(503, "channel events unavailable")
			return
		}
		var to string
		to, _, _, err = h.check(ctx, u, target)
		if err == nil {
			h.mu.Lock()
			if h.pending[u.ID] != nil {
				h.mu.Unlock()
				fail(409, "a raid is already counting down")
				return
			}
			c := &countdown{Target: target, At: time.Now().Add(10 * time.Second)}
			h.pending[u.ID] = c
			c.timer = time.AfterFunc(time.Until(c.At), func() { h.fire(u, to, c) })
			h.mu.Unlock()
			reply(w, 202, c)
			return
		}
	case "DELETE":
		h.mu.Lock()
		c := h.pending[u.ID]
		if c != nil {
			c.timer.Stop()
			delete(h.pending, u.ID)
		}
		h.mu.Unlock()
		if c == nil {
			fail(409, "no raid to cancel")
			return
		}
	}
	if errors.Is(err, pgx.ErrNoRows) {
		fail(409, "both channels must be live and the target must accept your raid")
		return
	}
	if err != nil {
		log.Printf("raid: %v", err)
		fail(500, "could not check raids")
		return
	}
	w.WriteHeader(204)
}

// Recheck both live channels and the target's current policy at the deadline.
// The target must follow the sender, not the other way around.
func (h *Handler) check(ctx context.Context, u *auth.User, target string) (string, int, directory.Channel, error) {
	rows, err := h.live(ctx)
	if err != nil {
		return "", 0, directory.Channel{}, err
	}
	viewers := -1
	var dest directory.Channel
	for _, row := range rows {
		if row.Broadcast == auth.Broadcast(u.Name) {
			viewers = row.Viewers
		}
		if row.Broadcast == auth.Broadcast(target) {
			dest = row
		}
	}
	if viewers < 0 || dest.Broadcast == "" {
		return "", 0, directory.Channel{}, pgx.ErrNoRows
	}
	var id string
	err = h.db.QueryRow(ctx, `SELECT t.id FROM users t JOIN users s ON s.id=$1
 LEFT JOIN raid_settings r ON r.channel_id=t.id
 WHERE lower(t.name)=$2 AND s.name=$3 AND t.id<>s.id
 AND s.role IN ('streamer','admin') AND t.role IN ('streamer','admin')
 AND (coalesce(r.accept,'all')='all' OR (r.accept='following' AND EXISTS
 (SELECT FROM follows WHERE follower_id=t.id AND channel_id=s.id)))`, u.ID, target, u.Name).Scan(&id)
	return id, viewers, dest, err
}

func (h *Handler) fire(u *auth.User, to string, c *countdown) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	id, n, dest, err := h.check(ctx, u, c.Target)
	h.mu.Lock()
	if h.pending[u.ID] != c {
		h.mu.Unlock()
		return
	}
	delete(h.pending, u.ID)
	h.mu.Unlock()
	if err != nil || id != to {
		return
	}
	if err := h.record(ctx, u.ID, to, "out", n, dest.Category, dest.Title, false); err != nil {
		log.Printf("raid log: %v", err)
		return
	}
	stream := auth.Broadcast(u.Name)
	h.mu.Lock()
	h.recent[stream] = c
	h.mu.Unlock()
	time.AfterFunc(30*time.Second, func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if h.recent[stream] == c {
			delete(h.recent, stream)
		}
	})
	data, _ := json.Marshal(events.Raid{From: u.Name, To: c.Target, Viewers: n})
	h.publish(u.ID, "raid.out", string(data))
	h.publish(to, "raid.in", string(data))
}
