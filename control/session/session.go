// Package session gives a viewer what they need to watch one broadcast: the
// relay's URL, a short-lived token that lets them subscribe to that broadcast
// and nothing else, and the LL-HLS URL for the fallback tier.
//
// The relay checks tokens through `moq auth serve`, which verifies them against
// the public half of the key this package signs with (deploy/relay). Tokens are
// EdDSA JWTs in the claims format `moq auth sign` writes.
package session

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/subculture-collective/zaal/control/delivery"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// MaxTTL is the longest a viewer's token may last. The player fetches a new
// one before the old one runs out, and the relay closes a session whose token
// has expired.
const MaxTTL = 10 * time.Minute

// Signer signs relay tokens with an Ed25519 key in the JWK format that
// `moq auth generate --algorithm EdDSA` writes.
type Signer struct {
	key ed25519.PrivateKey
	kid string
	// Now is the clock; tests replace it.
	Now func() time.Time
}

type jwk struct {
	Kty string `json:"kty"`
	Crv string `json:"crv"`
	X   string `json:"x"`
	D   string `json:"d"`
	Kid string `json:"kid"`
}

// LoadSigner reads the relay's private signing key; see LoadKey.
func LoadSigner(path string) (*Signer, error) {
	key, kid, err := LoadKey(path)
	if err != nil {
		return nil, err
	}
	return &Signer{key: key, kid: kid, Now: time.Now}, nil
}

// LoadKey reads a private Ed25519 key in the JWK format that
// `moq auth generate --algorithm EdDSA` writes, and its key ID. moq writes the
// JSON base64url-encoded; plain JSON is accepted too.
func LoadKey(path string) (ed25519.PrivateKey, string, error) {
	k, err := loadJWK(path)
	if err != nil {
		return nil, "", err
	}
	seed, err := base64.RawURLEncoding.DecodeString(k.D)
	if err != nil || len(seed) != ed25519.SeedSize {
		return nil, "", fmt.Errorf("%s: no private key; use the signing key, not public.jwk", path)
	}
	return ed25519.NewKeyFromSeed(seed), k.Kid, nil
}

func loadJWK(path string) (k jwk, err error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return k, err
	}
	text := strings.TrimSpace(string(raw))
	data := []byte(text)
	if !strings.HasPrefix(text, "{") {
		if data, err = base64.RawURLEncoding.DecodeString(strings.TrimRight(text, "=")); err != nil {
			return k, fmt.Errorf("%s: neither JSON nor base64url JSON", path)
		}
	}
	if err := json.Unmarshal(data, &k); err != nil {
		return k, fmt.Errorf("%s: %w", path, err)
	}
	if k.Kty != "OKP" || k.Crv != "Ed25519" {
		return k, fmt.Errorf("%s: need an Ed25519 key (moq auth generate --algorithm EdDSA)", path)
	}
	return k, nil
}

// Claims are what a token allows. Each entry is a broadcast path; the token
// covers that path and everything beneath it, as `moq auth sign` writes.
type Claims struct {
	Publish   []string
	Subscribe []string
	TTL       time.Duration
}

type payload struct {
	Publish   []string `json:"publish,omitempty"`
	Subscribe []string `json:"subscribe,omitempty"`
	Exp       int64    `json:"exp"`
	Iat       int64    `json:"iat"`
	// A random ID, so every viewer's token differs.
	Jti string `json:"jti"`
}

// Sign returns a token and when it expires.
func (s *Signer) Sign(c Claims) (string, time.Time, error) {
	if c.TTL <= 0 {
		return "", time.Time{}, errors.New("a token needs a positive lifetime")
	}
	now := s.Now()
	// The relay compares exp in whole seconds, so round down: never later than asked.
	exp := now.Add(c.TTL).Truncate(time.Second)
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	header, _ := json.Marshal(map[string]string{"typ": "JWT", "alg": "EdDSA", "kid": s.kid})
	body, err := json.Marshal(payload{
		Publish:   patterns(c.Publish),
		Subscribe: patterns(c.Subscribe),
		Exp:       exp.Unix(),
		Iat:       now.Unix(),
		Jti:       hex.EncodeToString(id),
	})
	if err != nil {
		return "", time.Time{}, err
	}
	signing := b64(header) + "." + b64(body)
	return signing + "." + b64(ed25519.Sign(s.key, []byte(signing))), exp, nil
}

// patterns turns broadcast paths into the relay's patterns, which name the
// path and everything beneath it.
func patterns(paths []string) []string {
	if len(paths) == 0 {
		return nil
	}
	out := make([]string, len(paths))
	for i, p := range paths {
		out[i] = p + "/**"
	}
	return out
}

func b64(b []byte) string { return base64.RawURLEncoding.EncodeToString(b) }

// Config is what the session endpoint hands out.
type Config struct {
	// RelayURL is the relay viewers connect to, such as https://relay.subcult.tv,
	// unless the Handler's Broker has relays.
	RelayURL string
	// TTL is how long a viewer's token lasts, at most MaxTTL.
	TTL time.Duration
	// HLS makes the LL-HLS playlist's URL. Without a template, hls_url is left
	// out of the reply.
	HLS HLSLinks
}

// Handler serves GET /api/session?broadcast=<name>. With a Broker, a player also
// sends relay=<id>, the relay it is on, when it renews, with slow=1 when it would
// rather have another because the picture stutters, and failed=<id> for each
// relay it just lost; cdn=<id> and failed_cdn=<id> say the same of CDNs. With
// hls_only=1 it asks for hls_url alone and will not connect to the relay.
type Handler struct {
	Signer *Signer
	Config Config
	// Broker picks the relay and the CDN. nil hands out Config.RelayURL and
	// Config.HLS, and so does a Broker that has none of the one or the other.
	Broker *delivery.Broker
	// TrustProxy takes the viewer's country from CF-IPCountry. Set it only behind
	// a proxy that sets or removes that header.
	TrustProxy bool
}

// Reply is the session endpoint's answer.
type Reply struct {
	Broadcast string `json:"broadcast"`
	RelayURL  string `json:"relay_url"`
	// Token lets the bearer subscribe to Broadcast and the paths beneath it,
	// such as its renditions, and nothing else. Pass it as the relay URL's
	// `jwt` query parameter. It is empty when RelayURL is another vendor's relay:
	// that address already holds the vendor's own token.
	Token     string    `json:"token"`
	ExpiresAt time.Time `json:"expires_at"`
	// Seconds from now until ExpiresAt, so a client with a wrong clock can
	// still schedule its renewal.
	ExpiresIn int64  `json:"expires_in"`
	HLSURL    string `json:"hls_url,omitempty"`
	// Seconds from now until HLSURL stops working. Absent: it does not.
	HLSExpiresIn int64 `json:"hls_expires_in,omitempty"`
	// Relay is the ID of the relay at RelayURL, when a Broker picked it.
	Relay string `json:"relay,omitempty"`
	// CDN is the ID of the CDN in HLSURL, when a Broker picked it.
	CDN string `json:"cdn,omitempty"`
	// MoQRetryIn says that every relay this viewer may use is full: play HLSURL,
	// and ask again after this many seconds. RelayURL still works, for a player that
	// does not know this field.
	MoQRetryIn int64 `json:"moq_retry_in,omitempty"`
}

// A broadcast is one path segment, as auth.Broadcast and the ingest streams
// name them. A slash would let a token reach other broadcasts' paths.
var broadcastName = regexp.MustCompile(`^[a-z0-9][a-z0-9_.-]{0,63}$`)

// ValidBroadcast reports whether name is a broadcast the endpoint signs for.
func ValidBroadcast(name string) bool {
	return broadcastName.MatchString(name) && !strings.Contains(name, "..")
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if h.Signer == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "relay sessions are not configured"})
		return
	}
	query := r.URL.Query()
	broadcast := query.Get("broadcast")
	if !ValidBroadcast(broadcast) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "broadcast: need a name such as alice.hang"})
		return
	}
	now := h.Signer.Now()
	reply := Reply{Broadcast: broadcast, RelayURL: h.Config.RelayURL}
	links, vendor := h.Config.HLS, delivery.Own
	if h.Broker != nil {
		viewer := delivery.Viewer{
			Broadcast:  broadcast,
			Country:    h.country(r),
			Relay:      query.Get("relay"),
			Slow:       query.Get("slow") == "1",
			Failed:     query["failed"],
			CDN:        query.Get("cdn"),
			FailedCDNs: query["failed_cdn"],
			HLSOnly:    query.Get("hls_only") == "1",
		}
		if cdn := h.Broker.ChooseCDN(r.Context(), viewer); cdn.ID != "" {
			reply.CDN, links = cdn.ID, links.For(cdn.URL)
		}
		viewer.HLS = links.Template != ""
		if relay := h.Broker.Choose(r.Context(), viewer); relay.ID != "" {
			reply.Relay, reply.RelayURL, vendor = relay.ID, relay.URL, relay.Vendor
			reply.MoQRetryIn = int64(relay.RetryMoQ / time.Second)
		}
	}
	url, expires := links.URL(broadcast, now)
	reply.HLSURL = url
	if !expires.IsZero() {
		reply.HLSExpiresIn = int64(expires.Sub(now) / time.Second)
	}
	// The player comes back as often on another vendor's relay, which is how it gets
	// the vendor's next token before this one is revoked.
	exp := now.Add(h.Config.TTL).Truncate(time.Second)
	if vendor == delivery.Own {
		// Another vendor never sees a token that our relays accept.
		var err error
		if reply.Token, exp, err = h.Signer.Sign(Claims{Subscribe: []string{broadcast}, TTL: h.Config.TTL}); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "could not sign a token"})
			return
		}
	}
	reply.ExpiresAt, reply.ExpiresIn = exp.UTC(), int64(exp.Sub(now)/time.Second)
	writeJSON(w, http.StatusOK, reply)
}

// country is the viewer's country as Cloudflare sends it, or "" when nothing
// trustworthy says.
func (h *Handler) country(r *http.Request) string {
	if values := r.Header.Values("CF-IPCountry"); h.TrustProxy && len(values) == 1 {
		return values[0]
	}
	return ""
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	_ = response.WriteJSON(w, status, body)
}
