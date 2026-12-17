package auth

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

type presentation struct {
	Screen string     `json:"screen,omitempty"`
	Title  string     `json:"title,omitempty"`
	Until  *time.Time `json:"until,omitempty"`
	Next   string     `json:"next,omitempty"`
	Link   string     `json:"link,omitempty"`
}

func (s *Service) presentation(w http.ResponseWriter, r *http.Request) {
	owner := UserFrom(r.Context()).ID
	if r.Method == http.MethodGet {
		s.readPresentation(w, r, owner)
		return
	}
	var p presentation
	if !decode(w, r, &p) {
		return
	}
	if p.Screen == "" {
		p = presentation{}
	} else {
		u, err := url.Parse(p.Link)
		if (p.Screen != "starting" && p.Screen != "brb" && p.Screen != "ending") || len(p.Title) > 240 || len(p.Next) > 240 || len(p.Link) > 512 || (p.Link != "" && (err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "https" && u.Scheme != "http"))) {
			writeError(w, 400, "Check the screen, text length and HTTP or HTTPS link.")
			return
		}
	}
	if _, err := s.db.Exec(r.Context(), "UPDATE users SET presentation=$1 WHERE id=$2", p, owner); err != nil {
		s.internal(w, "save presentation", err)
		return
	}
	writeJSON(w, 200, p)
}

func (s *Service) presentationSource(w http.ResponseWriter, r *http.Request) {
	token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok || len(s.cfg.ChatTokenSecret) == 0 {
		writeError(w, 401, "source authorization required")
		return
	}
	owner, err := chattoken.SourceOwner(s.cfg.ChatTokenSecret, token)
	if err != nil {
		writeError(w, 401, "source authorization expired")
		return
	}
	s.readPresentation(w, r, owner)
}

func (s *Service) readPresentation(w http.ResponseWriter, r *http.Request, owner string) {
	w.Header().Set("Cache-Control", "no-store")
	var data json.RawMessage
	err := s.db.QueryRow(r.Context(), "SELECT presentation FROM users WHERE id=$1 AND role IN ('streamer','admin')", owner).Scan(&data)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 403, "channel access ended")
		return
	}
	if err != nil {
		s.internal(w, "read presentation", err)
		return
	}
	writeJSON(w, 200, data)
}
