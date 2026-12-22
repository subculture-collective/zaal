package auth

import (
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

const (
	pairTTL   = 5 * time.Minute
	sourceTTL = 30 * 24 * time.Hour
)

type eventPair struct {
	owner   string
	expires time.Time
}

// chatToken gives the signed-in user a short-lived token that connects them to
// a chat gateway. The role is the one the account has now.
func (s *Service) chatToken(w http.ResponseWriter, r *http.Request) {
	if len(s.cfg.ChatTokenSecret) == 0 {
		writeError(w, http.StatusServiceUnavailable, "chat is not configured")
		return
	}
	u := UserFrom(r.Context())
	expires := time.Now().Add(chattoken.TTL)
	token, err := chattoken.Sign(s.cfg.ChatTokenSecret, u.ID,
		chattoken.Identity{Name: u.Name, Role: string(u.Role)}, expires)
	if err != nil {
		s.internal(w, "sign chat token", err)
		return
	}
	if r.Method == http.MethodGet {
		s.cfg.Addresses.ObserveChat(r, s.db, u.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "name": u.Name, "expires_at": expires.UTC()})
}

func (s *Service) eventToken(w http.ResponseWriter, r *http.Request) {
	if len(s.cfg.ChatTokenSecret) == 0 {
		writeError(w, 503, "events are not configured")
		return
	}
	owner := UserFrom(r.Context()).ID
	expires := time.Now().Add(chattoken.TTL).UTC().Truncate(time.Second)
	token, err := chattoken.Events(s.cfg.ChatTokenSecret, owner, expires)
	if err != nil {
		s.internal(w, "sign event token", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, map[string]any{"token": token, "channel": "events:" + owner, "expires_at": expires})
}

// eventPair creates a short-lived, one-use code for a browser source. It is
// returned only in the authenticated desk response and is never put in a URL.
func (s *Service) eventPair(w http.ResponseWriter, r *http.Request) {
	if len(s.cfg.ChatTokenSecret) == 0 {
		writeError(w, http.StatusServiceUnavailable, "events are not configured")
		return
	}
	code := rand.Text()
	hash := sha256.Sum256([]byte(code))
	now := time.Now()
	s.pairMu.Lock()
	for key, pair := range s.pairs {
		if !pair.expires.After(now) || pair.owner == UserFrom(r.Context()).ID {
			delete(s.pairs, key)
		}
	}
	s.pairs[hash] = eventPair{owner: UserFrom(r.Context()).ID, expires: now.Add(pairTTL)}
	s.pairMu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"code": code, "expires_at": now.Add(pairTTL).UTC()})
}

// endPairings ends every browser source the streamer paired, and any code not
// used yet. A source keeps its event token until that runs out.
func (s *Service) endPairings(w http.ResponseWriter, r *http.Request) {
	owner := UserFrom(r.Context()).ID
	if _, err := s.db.Exec(r.Context(), "UPDATE users SET source_generation = source_generation + 1 WHERE id = $1", owner); err != nil {
		s.internal(w, "end source pairings", err)
		return
	}
	s.pairMu.Lock()
	for key, pair := range s.pairs {
		if pair.owner == owner {
			delete(s.pairs, key)
		}
	}
	s.pairMu.Unlock()
	w.WriteHeader(http.StatusNoContent)
}

// eventSource exchanges a one-use pairing code, then renews the resulting
// source credential. Both bearers can subscribe only to the owner's events.
func (s *Service) eventSource(w http.ResponseWriter, r *http.Request) {
	if len(s.cfg.ChatTokenSecret) == 0 {
		writeError(w, http.StatusServiceUnavailable, "events are not configured")
		return
	}
	credential := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	if credential == "" || credential == r.Header.Get("Authorization") {
		writeError(w, http.StatusUnauthorized, "source authorization required")
		return
	}
	owner, paired := s.takeEventPair(credential)
	var generation int
	if !paired {
		var err error
		owner, generation, err = chattoken.SourceOwner(s.cfg.ChatTokenSecret, credential)
		if err != nil {
			writeError(w, http.StatusUnauthorized, "source authorization expired")
			return
		}
	}
	var role Role
	var current int
	err := s.db.QueryRow(r.Context(), "SELECT role, source_generation FROM users WHERE id = $1", owner).Scan(&role, &current)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusForbidden, "channel access ended")
		return
	}
	if err != nil {
		s.internal(w, "read source role", err)
		return
	}
	if role != Streamer && role != Admin {
		writeError(w, http.StatusForbidden, "channel access ended")
		return
	}
	if !paired && generation != current {
		writeError(w, http.StatusUnauthorized, "source pairing replaced")
		return
	}
	expires := time.Now().Add(chattoken.TTL).UTC().Truncate(time.Second)
	token, err := chattoken.Events(s.cfg.ChatTokenSecret, owner, expires)
	if err != nil {
		s.internal(w, "sign event token", err)
		return
	}
	source, err := chattoken.Source(s.cfg.ChatTokenSecret, owner, current, time.Now().Add(sourceTTL))
	if err != nil {
		s.internal(w, "sign source credential", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]any{"token": token, "channel": "events:" + owner, "expires_at": expires, "credential": source})
}

func (s *Service) takeEventPair(code string) (string, bool) {
	hash := sha256.Sum256([]byte(code))
	s.pairMu.Lock()
	defer s.pairMu.Unlock()
	pair, ok := s.pairs[hash]
	delete(s.pairs, hash)
	return pair.owner, ok && pair.expires.After(time.Now())
}

// SourceHandler authenticates a paired browser source whose pairing has not
// been replaced. The reader must check
// the owner's current role when loading the channel state.
func (s *Service) SourceHandler(read func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || len(s.cfg.ChatTokenSecret) == 0 {
			writeError(w, 401, "source authorization required")
			return
		}
		owner, generation, err := chattoken.SourceOwner(s.cfg.ChatTokenSecret, token)
		if err != nil {
			writeError(w, 401, "source authorization expired")
			return
		}
		var current int
		err = s.db.QueryRow(r.Context(), "SELECT source_generation FROM users WHERE id = $1", owner).Scan(&current)
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, 403, "channel access ended")
			return
		}
		if err != nil {
			s.internal(w, "read source pairing", err)
			return
		}
		if generation != current {
			writeError(w, 401, "source pairing replaced")
			return
		}
		read(w, r, owner)
	}
}
