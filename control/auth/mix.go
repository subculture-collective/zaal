package auth

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

type layers struct {
	Scenes bool `json:"scenes"`
	Alerts bool `json:"alerts"`
	Ticker bool `json:"ticker"`
	Names  bool `json:"names"`
}

func (s *Service) mixLayers(w http.ResponseWriter, r *http.Request) {
	owner := UserFrom(r.Context()).ID
	var l layers
	var err error
	if r.Method == http.MethodGet {
		err = s.db.QueryRow(r.Context(), "SELECT mix_layers FROM users WHERE id=$1", owner).Scan(&l)
	} else {
		if !decode(w, r, &l) {
			return
		}
		_, err = s.db.Exec(r.Context(), "UPDATE users SET mix_layers=mix_layers || $1::jsonb WHERE id=$2", l, owner)
	}
	if err != nil {
		s.internal(w, "mix layers", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, 200, l)
}

// Only the internal mixer listener can resolve a Stage room to a channel grant.
func (s *Service) mixState(w http.ResponseWriter, r *http.Request) {
	var owner string
	var l layers
	var scene, items json.RawMessage
	var media string
	err := s.db.QueryRow(r.Context(), `SELECT u.id,mix_layers,coalesce(mix_layers->>'media',''),presentation,coalesce(settings->'items','[]')
 FROM users u LEFT JOIN channel_goals ON user_id=u.id
 WHERE lower(u.name)=$1 AND role IN ('streamer','admin')`, r.URL.Query().Get("room")).Scan(&owner, &l, &media, &scene, &items)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, 404, "unknown channel")
		return
	}
	if err != nil {
		s.internal(w, "mix state", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	state := map[string]any{"names": l.Names, "channel": "events:" + owner}
	if media != "" {
		state["media"] = media
	}
	if l.Scenes {
		state["scene"] = scene
	}
	if l.Ticker {
		state["items"] = items
	}
	if l.Alerts && len(s.cfg.ChatTokenSecret) > 0 {
		state["alerts"] = true
	}
	// Commands must still reach a mixer whose alerts layer is hidden.
	if len(s.cfg.ChatTokenSecret) > 0 && r.URL.Query().Get("grant") == "1" {
		expires := time.Now().Add(chattoken.TTL).UTC().Truncate(time.Second)
		token, err := chattoken.Events(s.cfg.ChatTokenSecret, owner, expires)
		if err != nil {
			s.internal(w, "mix grant", err)
			return
		}
		state["token"] = token
		state["expires_at"] = expires
	}
	writeJSON(w, 200, state)
}
