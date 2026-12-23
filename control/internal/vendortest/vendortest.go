// Package vendortest stands in for another vendor's MoQ relay in tests. It has the token
// API of Cloudflare's, written from its reference on 2026-12-23
// (https://developers.cloudflare.com/api/resources/moq/subresources/relays/subresources/tokens/),
// and it answers a local moq-relay's auth requests, so that the relay takes those tokens in
// the URL's path as Cloudflare's does. Nobody has compared it with the real API.
package vendortest

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"
)

// TokensPath is where the token API is, as under https://api.cloudflare.com.
const TokensPath = "/client/v4/accounts/023e105f4ecef8ad9ca31a8372d0c353/moq/relays/a1b2c3d4e5f67890a1b2c3d4e5f67890/tokens"

// AuthPath is where a moq-relay with `auth.url` asks about its sessions.
const AuthPath = "/auth"

// maxTokens is how many tokens a relay takes, the two it is made with included.
const maxTokens = 10

// Token is one of the relay's tokens, as the API writes it.
type Token struct {
	ID         string    `json:"jti"`
	Label      string    `json:"label"`
	Operations []string  `json:"operations"`
	Created    time.Time `json:"created"`
	Expires    time.Time `json:"expires"`
	Secret     string    `json:"secret,omitempty"`
}

// Vendor is one relay's tokens. Set the exported fields before it is used.
type Vendor struct {
	// APIToken is what the token API wants as a bearer token.
	APIToken string
	// Operations are what a new token may do whatever was asked for, if not nil.
	Operations []string

	mu      sync.Mutex
	tokens  []Token
	down    bool
	closing bool
}

// New returns a relay with its first two tokens, and the one of them that can publish.
func New(apiToken string) (v *Vendor, publishToken string) {
	v = &Vendor{APIToken: apiToken}
	publishToken = v.add("default publish", []string{"publish", "subscribe"}, time.Now().AddDate(1, 0, 0)).Secret
	v.add("default subscribe", []string{"subscribe"}, time.Now().AddDate(1, 0, 0))
	return v, publishToken
}

func (v *Vendor) add(label string, operations []string, expires time.Time) Token {
	id := make([]byte, 16)
	_, _ = rand.Read(id)
	token := Token{
		ID: hex.EncodeToString(id), Label: label, Operations: operations,
		Created: time.Now(), Expires: expires, Secret: "secret-" + rand.Text(),
	}
	v.tokens = append(v.tokens, token)
	return token
}

// Tokens returns the tokens the relay accepts now.
func (v *Vendor) Tokens() []Token {
	v.mu.Lock()
	defer v.mu.Unlock()
	return slices.Clone(v.tokens)
}

// SetDown makes the token API fail.
func (v *Vendor) SetDown(down bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.down = down
}

// SetClosing makes the relay's next question about each session it has end that session.
// New sessions are still let in.
func (v *Vendor) SetClosing(closing bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.closing = closing
}

func (v *Vendor) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if r.URL.Path == AuthPath {
		v.auth(w, r)
		return
	}
	id, ok := strings.CutPrefix(r.URL.Path, TokensPath)
	id = strings.TrimPrefix(id, "/")
	switch {
	case !ok:
		reply(w, http.StatusNotFound, nil, 21007, "A MoQ relay with this ID was not found.")
	case v.down:
		http.Error(w, "<html>down</html>", http.StatusBadGateway)
	case r.Header.Get("Authorization") != "Bearer "+v.APIToken:
		reply(w, http.StatusForbidden, nil, 10000, "Authentication error")
	case r.Method == http.MethodGet && id == "":
		tokens := slices.Clone(v.tokens)
		for i := range tokens {
			tokens[i].Secret = ""
		}
		reply(w, http.StatusOK, tokens, 0, "")
	case r.Method == http.MethodPost && id == "":
		v.create(w, r)
	case r.Method == http.MethodDelete && id != "":
		// An unknown token is no error either.
		v.tokens = slices.DeleteFunc(v.tokens, func(t Token) bool { return t.ID == id })
		reply(w, http.StatusOK, nil, 0, "")
	default:
		reply(w, http.StatusMethodNotAllowed, nil, 10405, "Method not allowed")
	}
}

func (v *Vendor) create(w http.ResponseWriter, r *http.Request) {
	var want struct {
		Operations []string  `json:"operations"`
		Expires    time.Time `json:"expires"`
		Label      string    `json:"label"`
	}
	switch err := json.NewDecoder(r.Body).Decode(&want); {
	case err != nil || len(want.Operations) == 0:
		reply(w, http.StatusBadRequest, nil, 21010, "Invalid operations.")
	case time.Until(want.Expires) > 366*24*time.Hour:
		reply(w, http.StatusBadRequest, nil, 21012, "The expiry is too far away.")
	case len(v.tokens) >= maxTokens:
		reply(w, http.StatusConflict, nil, 21009, "The relay has the most tokens it can have.")
	default:
		if v.Operations != nil {
			want.Operations = v.Operations
		}
		reply(w, http.StatusCreated, []Token{v.add(want.Label, want.Operations, want.Expires)}, 0, "")
	}
}

func reply(w http.ResponseWriter, status int, tokens []Token, code int, message string) {
	errs := []any{}
	if code != 0 {
		errs = append(errs, map[string]any{"code": code, "message": message})
	}
	result := map[string]any{}
	if tokens != nil {
		result["issuers"] = []any{
			// The reference says that other kinds may come, to be passed over.
			map[string]any{"type": "another_kind", "issuer": "someone"},
			map[string]any{"type": "cloudflare_jwt", "issuer": "cloudflare", "cloudflare_tokens": tokens},
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"success": status < 300, "errors": errs, "messages": []any{}, "result": result,
	})
}

// auth answers moq-relay: a session may do what the token that is its path may.
func (v *Vendor) auth(w http.ResponseWriter, r *http.Request) {
	var session struct {
		Event string `json:"event"`
		Path  string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&session); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if session.Event == "revalidate" {
		// Cloudflare keeps a session open whose token was revoked.
		if v.closing {
			http.Error(w, "closing", http.StatusForbidden)
			return
		}
	}
	for _, t := range v.tokens {
		if "/"+t.Secret != "/"+strings.Trim(session.Path, "/") || time.Now().After(t.Expires) {
			continue
		}
		// The token is no part of the names: every session is at the root.
		grant := map[string]any{"root": "", "subscribe": []string{""}, "publish": []string{}}
		if slices.Contains(t.Operations, "publish") {
			grant["publish"] = []string{""}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(grant)
		return
	}
	http.Error(w, fmt.Sprintf("no such token at %s", session.Event), http.StatusForbidden)
}
