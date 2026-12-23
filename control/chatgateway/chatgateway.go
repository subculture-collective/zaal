// Package chatgateway tells a chat room which gateways on other servers it may connect to
// (deploy/chat/README.md, "Gateways on other servers"). Without any, a page uses the gateways
// at home, as it does when this package leaves the choice empty.
package chatgateway

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"log"
	"math/rand/v2"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

// Config is the file that lists the gateways. An empty list keeps every viewer at home.
type Config struct {
	Gateways []Gateway `json:"gateways"`
}

// Gateway is one chat gateway on another server.
type Gateway struct {
	// ID names the gateway in logs and metrics.
	ID string `json:"id"`
	// URL is where a browser connects, such as wss://chat-1.example.com/connection/websocket.
	URL string `json:"url"`
	// Weight is the gateway's share of the viewers, 1 if absent. At 0 it is one a viewer turns
	// to only when they lose another.
	Weight *int `json:"weight"`
}

func (g Gateway) weight() int {
	if g.Weight == nil {
		return 1
	}
	return *g.Weight
}

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

// Load reads and checks the file.
func Load(path string) (Config, error) {
	var c Config
	data, err := os.ReadFile(path)
	if err != nil {
		return c, err
	}
	d := json.NewDecoder(bytes.NewReader(data))
	d.DisallowUnknownFields()
	if err := d.Decode(&c); err != nil {
		return c, err
	}
	return c, c.check()
}

func (c Config) check() error {
	seen := map[string]bool{}
	for _, g := range c.Gateways {
		if !idPattern.MatchString(g.ID) || seen[g.ID] {
			return fmt.Errorf("gateway id %q: need lower-case letters, digits and hyphens, once each", g.ID)
		}
		seen[g.ID] = true
		u, err := url.Parse(g.URL)
		if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
			(u.Scheme != "wss" && (u.Scheme != "ws" || !net.ParseIP(u.Hostname()).IsLoopback())) {
			return fmt.Errorf("gateway %s: url: need wss://host/path", g.ID)
		}
		if w := g.weight(); w < 0 || w > 1000 {
			return fmt.Errorf("gateway %s: weight: need 0 to 1000", g.ID)
		}
	}
	return nil
}

// A gateway that stops answering gets no new viewers after at most 13 s. Those it had, and any
// sent to it meanwhile, go to the next one by themselves.
const (
	checkEvery   = 5 * time.Second
	checkTimeout = 3 * time.Second
	failuresDown = 2
	passesUp     = 3
)

var healthy = promauto.NewGaugeVec(prometheus.GaugeOpts{
	Name: "switchtv_chat_gateway_healthy",
	Help: "1 while the chat gateway on another server answers and gets new viewers.",
}, []string{"gateway"})

type gateway struct {
	Gateway
	up atomic.Bool
	// Only the gateway's own check loop uses these.
	checked bool
	streak  int // checks in a row that disagree with up
}

func (g *gateway) set(up bool) {
	g.up.Store(up)
	value := 0.0
	if up {
		value = 1
	}
	healthy.WithLabelValues(g.ID).Set(value)
}

// observe takes the result of one check. The first counts at once, so a restart sends nobody to
// a gateway that is down.
func (g *gateway) observe(err error) {
	ok := err == nil
	if ok == g.up.Load() {
		g.checked, g.streak = true, 0
		return
	}
	g.streak++
	need := failuresDown
	if ok {
		need = passesUp
	}
	if g.checked && g.streak < need {
		return
	}
	g.checked, g.streak = true, 0
	g.set(ok)
	if ok {
		log.Printf("chat gateway %s is back", g.ID)
	} else {
		log.Printf("chat gateway %s is down: %v", g.ID, err)
	}
}

// Handler answers pages that ask where to connect.
type Handler struct {
	db       *pgxpool.Pool
	user     func(*http.Request) (*auth.User, error)
	key      ed25519.PrivateKey
	gateways []*gateway
	client   *http.Client
}

// New returns a handler for the gateways in cfg, which get tokens signed with key.
func New(cfg Config, key ed25519.PrivateKey, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) *Handler {
	// Every check connects anew, as a viewer does; an open connection would hide an expired
	// certificate.
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DisableKeepAlives = true
	h := &Handler{db: db, user: user, key: key, client: &http.Client{Transport: transport, Timeout: checkTimeout}}
	for _, g := range cfg.Gateways {
		each := &gateway{Gateway: g}
		each.set(true)
		h.gateways = append(h.gateways, each)
	}
	return h
}

// Run checks every gateway until ctx ends.
func (h *Handler) Run(ctx context.Context) {
	var loops sync.WaitGroup
	for _, g := range h.gateways {
		loops.Go(func() {
			ticker := time.NewTicker(checkEvery)
			defer ticker.Stop()
			for {
				err := h.check(ctx, g.URL)
				if ctx.Err() != nil {
					return
				}
				g.observe(err)
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		})
	}
	loops.Wait()
}

// check asks for the WebSocket's address without a WebSocket. A gateway answers that such a
// request is a bad one; one that lost its link home is stopped and does not answer.
func (h *Handler) check(ctx context.Context, address string) error {
	// ws and wss become http and https.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http"+address[len("ws"):], nil)
	if err != nil {
		return err
	}
	res, err := h.client.Do(req)
	if err != nil {
		return err
	}
	_ = res.Body.Close()
	if res.StatusCode >= http.StatusInternalServerError {
		return fmt.Errorf("status %d", res.StatusCode)
	}
	return nil
}

// Reply says where a page connects, in the order to try. After the last comes the gateway at
// home, which the page knows by itself; with none listed it goes straight there.
type Reply struct {
	Gateways []string `json:"gateways"`
	// Token connects a signed-in viewer to these gateways, in the channel asked for only.
	Token string `json:"token,omitempty"`
}

// Routes adds GET /api/chat/gateways?channel=chat:<name>.
func (h *Handler) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/chat/gateways", h.serve)
}

func (h *Handler) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	reply, err := h.choose(r)
	if err != nil {
		// The page goes home.
		log.Printf("chat gateways: %v", err)
		http.Error(w, `{"error":"unavailable"}`, http.StatusServiceUnavailable)
		return
	}
	_ = json.NewEncoder(w).Encode(reply)
}

func (h *Handler) choose(r *http.Request) (Reply, error) {
	home := Reply{Gateways: []string{}}
	urls := h.order()
	if len(urls) == 0 {
		return home, nil
	}
	u, err := h.user(r)
	if err != nil {
		return home, err
	}
	if u == nil {
		return Reply{Gateways: urls}, nil
	}
	channel := r.FormValue("channel")
	moderates, err := h.moderates(r.Context(), u, channel)
	if err != nil || moderates {
		return home, err
	}
	token, err := chattoken.SignRemote(h.key, chattoken.Proof{
		UserID: u.ID, Name: u.Name, Role: string(u.Role), Channel: channel,
	}, time.Now().Add(chattoken.TTL))
	if err != nil {
		return home, err
	}
	return Reply{Gateways: urls, Token: token}, nil
}

// moderates reports whether the user has powers in the channel's chat. The chat service takes no
// moderation from a gateway on another server, so whoever takes over such a server gets nobody's
// powers; those who have them connect at home.
func (h *Handler) moderates(ctx context.Context, u *auth.User, channel string) (bool, error) {
	if u.Role == auth.Moderator || u.Role == auth.Admin {
		return true, nil
	}
	// The chat service finds a channel's owner without regard to case too.
	name := strings.TrimSuffix(strings.TrimPrefix(channel, "chat:"), ".hang")
	var yes bool
	err := h.db.QueryRow(ctx, `SELECT EXISTS (SELECT FROM users c WHERE lower(c.name) = lower($2) AND (c.id = $1
 OR EXISTS (SELECT FROM channel_moderators WHERE channel_id = c.id AND user_id = $1)))`, u.ID, name).Scan(&yes)
	return yes, err
}

// order draws the gateways that are up, each by its weight, so that viewers spread over them and
// those of a lost gateway spread over the rest.
func (h *Handler) order() []string {
	var left []*gateway
	total := 0
	for _, g := range h.gateways {
		if g.up.Load() {
			left = append(left, g)
			total += g.weight()
		}
	}
	urls := make([]string, 0, len(left))
	for len(left) > 0 {
		i := 0
		if total > 0 {
			for n := rand.IntN(total); n >= left[i].weight(); i++ {
				n -= left[i].weight()
			}
		}
		urls = append(urls, left[i].URL)
		total -= left[i].weight()
		left = append(left[:i], left[i+1:]...)
	}
	return urls
}
