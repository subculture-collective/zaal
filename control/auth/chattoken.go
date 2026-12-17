package auth

import (
	"net/http"
	"time"

	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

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
