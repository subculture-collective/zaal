// Package golive lets a streamer go live from their browser: it hands out the
// short-lived relay token the browser publishes with (web/src/golive).
//
// The browser publishes straight to the relay, so a token is all that stands
// between a page and a channel. It allows the streamer's own broadcast and
// nothing else, and the page renews it while it is live. The relay closes a
// publisher whose token ran out, so a stream ends within one token's lifetime
// of the last renewal: after a sign-out, the loss of the role or the slot, or
// an end the streamer asked for.
package golive

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"log"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/ratelimit"
	"github.com/subculture-collective/zaal/control/internal/response"
	"github.com/subculture-collective/zaal/control/session"
)

// Only the outcome is a label. Tokens and sessions are never logged.
var tokens = promauto.NewCounterVec(prometheus.CounterOpts{
	Name: "switchtv_publish_token_requests_total",
	Help: "Browser streams' requests for a relay token, by outcome.",
}, []string{"result"})

// Config is what a Handler needs.
type Config struct {
	User func(*http.Request) (*auth.User, error)
	// Slotted reports whether a broadcast has a slot on the ingest gateway. The
	// slots are the channels the packager, transcoder and recorder follow, so a
	// stream without one would reach MoQ viewers only.
	Slotted func(broadcast string) bool
	// Announced asks the relay which broadcasts it has now.
	Announced func(context.Context) ([]string, error)
	// Signer signs the tokens. Without one the endpoint answers 503.
	Signer *session.Signer
	// RelayURL is the home relay, which every publisher uses. A viewer's relay is
	// picked for them (control/delivery), and takes no publishers.
	RelayURL string
	// TTL is how long a token lasts.
	TTL time.Duration
}

// Handler serves the publish tokens.
type Handler struct {
	Config
	limit *ratelimit.Limiter

	mu sync.Mutex
	// current is who may publish each broadcast from a browser. It holds one
	// entry a streamer at most. It is kept in memory: after a restart of this
	// process the first session to renew is taken for the current one, so that a
	// restart ends nobody's stream.
	current map[string]publisher
}

type publisher struct {
	// session is the browser session that may go on, or "" after its end.
	session string
	// before is the session this one replaced, until it renews. A page that never
	// got on air, because its camera failed or it cannot reach the relay, ends its
	// session at once, and the stream it was to replace goes on.
	before string
}

// New returns a handler.
func New(cfg Config) *Handler {
	// A page renews about once in three quarters of a token's lifetime. The rest
	// is room for retries on a bad connection.
	return &Handler{Config: cfg, limit: ratelimit.New(2*time.Second, 15), current: map[string]publisher{}}
}

// Routes adds POST and DELETE /api/channel/publish.
func (h *Handler) Routes(public *http.ServeMux) {
	guard := http.NewCrossOriginProtection()
	public.Handle("POST /api/channel/publish", guard.Handler(http.HandlerFunc(h.issue)))
	public.Handle("DELETE /api/channel/publish", guard.Handler(http.HandlerFunc(h.end)))
}

type request struct {
	// Session is the reply's session when the page renews, and empty when the
	// streamer goes live.
	Session string `json:"session"`
	// TakeOver goes live although the channel is live already, from streaming
	// software or another browser. The relay then plays the newest publisher.
	TakeOver bool `json:"take_over"`
}

// Reply is what the page publishes with.
type Reply struct {
	Broadcast string `json:"broadcast"`
	// Session names this stream when the page renews its token or ends it.
	Session  string `json:"session"`
	RelayURL string `json:"relay_url"`
	// Token lets the bearer publish Broadcast and the paths beneath it, and
	// nothing else.
	Token string `json:"token"`
	// ExpiresIn is in seconds, so that a wrong clock does not matter.
	ExpiresIn int64 `json:"expires_in"`
	// ServerTime lets the page see that its own clock is wrong: the stream's
	// timestamps come from it.
	ServerTime time.Time `json:"server_time"`
}

var sessionPattern = regexp.MustCompile(`^[A-Z2-7]{26}$`)

// streamer answers for anyone who may not publish, and otherwise returns their
// broadcast and what they asked for.
func (h *Handler) streamer(w http.ResponseWriter, r *http.Request) (*auth.User, string, request, bool) {
	w.Header().Set("Cache-Control", "no-store")
	var req request
	u, err := h.User(r)
	switch {
	case err != nil:
		log.Printf("go live: %v", err)
		refuse(w, "error", http.StatusInternalServerError, "Going live is unavailable. Try again.")
		return nil, "", req, false
	case u == nil:
		refuse(w, "signed_out", http.StatusUnauthorized, "Sign in first.")
		return nil, "", req, false
	case u.Role != auth.Streamer && u.Role != auth.Admin:
		refuse(w, "role", http.StatusForbidden, "Only a streamer can go live.")
		return nil, "", req, false
	}
	if ok, wait := h.limit.Allow(u.ID, time.Now()); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
		refuse(w, "limited", http.StatusTooManyRequests, "Too many attempts. Wait a moment and try again.")
		return nil, "", req, false
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<10))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); (err != nil && !errors.Is(err, io.EOF)) || (req.Session != "" && !sessionPattern.MatchString(req.Session)) {
		refuse(w, "bad_request", http.StatusBadRequest, "The request is not valid.")
		return nil, "", req, false
	}
	return u, auth.Broadcast(u.Name), req, true
}

// issue gives a streamer a token to publish with. Without a session it starts
// a stream; with one it renews that stream's token.
func (h *Handler) issue(w http.ResponseWriter, r *http.Request) {
	u, broadcast, req, ok := h.streamer(w, r)
	if !ok {
		return
	}
	if h.Signer == nil {
		refuse(w, "error", http.StatusServiceUnavailable, "Going live from the browser is not set up on this server.")
		return
	}
	if !h.Slotted(broadcast) {
		refuse(w, "no_slot", http.StatusForbidden, "Streaming is not set up for your channel yet. Ask the people who run this site for a streaming slot.")
		return
	}
	result := "renewed"
	if req.Session == "" {
		if !req.TakeOver && !h.free(w, r, broadcast) {
			return
		}
		result, req.Session = "started", rand.Text()
		h.mu.Lock()
		h.current[broadcast] = publisher{session: req.Session, before: h.current[broadcast].session}
		h.mu.Unlock()
		log.Printf("go live: user %s went live from a browser (took over: %v)", u.ID, req.TakeOver)
	} else if !h.renews(broadcast, req.Session) {
		refuse(w, "ended", http.StatusGone, "This stream was ended, or your channel went live from another browser.")
		return
	}
	now := h.Signer.Now()
	token, exp, err := h.Signer.Sign(session.Claims{Publish: []string{broadcast}, TTL: h.TTL})
	if err != nil {
		log.Printf("go live: sign a token: %v", err)
		refuse(w, "error", http.StatusInternalServerError, "Going live is unavailable. Try again.")
		return
	}
	tokens.WithLabelValues(result).Inc()
	_ = response.WriteJSON(w, http.StatusOK, Reply{
		Broadcast: broadcast, Session: req.Session, RelayURL: h.RelayURL, Token: token,
		ExpiresIn: int64(exp.Sub(now) / time.Second), ServerTime: now.UTC(),
	})
}

// free reports whether nobody publishes the broadcast now, and answers when
// somebody does. It asks the relay itself, because the directory's list may be
// a second old.
func (h *Handler) free(w http.ResponseWriter, r *http.Request, broadcast string) bool {
	paths, err := h.Announced(r.Context())
	if err != nil {
		log.Printf("go live: %v", err)
		refuse(w, "error", http.StatusServiceUnavailable, "Could not check whether your channel is live already. Try again.")
		return false
	}
	if slices.Contains(paths, broadcast) {
		tokens.WithLabelValues("live").Inc()
		_ = response.WriteJSON(w, http.StatusConflict, map[string]any{
			"error": "Your channel is live already, from streaming software or another browser.",
			"live":  true,
		})
		return false
	}
	return true
}

// renews reports whether a session may go on publishing the broadcast.
func (h *Handler) renews(broadcast, id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if now, known := h.current[broadcast]; known && now.session != id {
		return false
	}
	h.current[broadcast] = publisher{session: id}
	return true
}

// ends takes the right to publish from a session, and reports whether it had it.
func (h *Handler) ends(broadcast, id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	now, known := h.current[broadcast]
	if known && now.session != id {
		return false
	}
	h.current[broadcast] = publisher{session: now.before}
	return true
}

// end stops a session's renewals, so that no copy of the page can go on. The
// page closes its own connection to the relay.
func (h *Handler) end(w http.ResponseWriter, r *http.Request) {
	u, broadcast, req, ok := h.streamer(w, r)
	if !ok {
		return
	}
	if req.Session != "" && h.ends(broadcast, req.Session) {
		tokens.WithLabelValues("stopped").Inc()
		log.Printf("go live: user %s ended their browser stream", u.ID)
	}
	w.WriteHeader(http.StatusNoContent)
}

func refuse(w http.ResponseWriter, result string, status int, reason string) {
	tokens.WithLabelValues(result).Inc()
	_ = response.WriteJSON(w, status, map[string]string{"error": reason})
}
