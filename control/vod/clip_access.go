package vod

// Who may clip a channel (#788): its streamer turns clips off, or keeps them to followers or
// moderators.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/session"
)

const (
	clipsForEveryone   = "everyone"
	clipsForFollowers  = "followers"
	clipsForModerators = "moderators"
	// maxFollowDays matches the column's check.
	maxFollowDays = 3650
)

type clipSettings struct {
	Enabled bool `json:"enabled"`
	// Who may clip while clips are on: everyone signed in, followers or moderators.
	Who string `json:"who"`
	// FollowDays is how long a follower must have followed; 0 is any follower.
	FollowDays int `json:"follow_days"`
}

var defaultClipSettings = clipSettings{Enabled: true, Who: clipsForEveryone}

// refusal says why userID may not clip broadcast, or "" if they may. A viewer who is signed
// out ("") is refused only when nobody may clip, as they can still sign in. The channel's
// moderators, its streamer among them, are never held to the followers rule.
func (c *Clips) refusal(ctx context.Context, broadcast, userID string) (string, error) {
	var owner string
	var s clipSettings
	// A broadcast with no settings, or no account, is open to everyone.
	err := c.db.QueryRow(ctx, `SELECT u.id, s.enabled, s.who, s.follow_days FROM users u
		JOIN clip_settings s ON s.user_id = u.id
		WHERE lower(u.name) || '.hang' = $1 AND u.role IN ('streamer', 'admin')`,
		broadcast).Scan(&owner, &s.Enabled, &s.Who, &s.FollowDays)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return "", nil
	case err != nil:
		return "", err
	case !s.Enabled:
		return "clips are turned off on this channel", nil
	case s.Who == clipsForEveryone || userID == "":
		return "", nil
	}
	moderator, err := auth.CanModerate(ctx, c.db, userID, owner)
	if err != nil || moderator {
		return "", err
	}
	if s.Who == clipsForModerators {
		return "only moderators can clip this channel", nil
	}
	var since time.Time
	err = c.db.QueryRow(ctx, "SELECT created_at FROM follows WHERE follower_id = $1 AND channel_id = $2",
		userID, owner).Scan(&since)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return "only followers can clip this channel", nil
	case err != nil:
		return "", err
	case c.vod.now().Sub(since) < time.Duration(s.FollowDays)*24*time.Hour:
		days := "days"
		if s.FollowDays == 1 {
			days = "day"
		}
		return fmt.Sprintf("only people who have followed for %d %s can clip this channel", s.FollowDays, days), nil
	}
	return "", nil
}

// access answers GET /api/channels/{channel}/clip-access, so the player can leave the Clip
// button out. Making a clip checks again.
func (c *Clips) access(w http.ResponseWriter, r *http.Request) {
	broadcast := auth.Broadcast(r.PathValue("channel"))
	if !session.ValidBroadcast(broadcast) {
		c.vod.fail(w, r, &httpError{http.StatusNotFound, "no such channel"})
		return
	}
	userID, err := c.viewer(r)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	reason, err := c.refusal(r.Context(), broadcast, userID)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	respond(w, struct {
		Allowed bool   `json:"allowed"`
		Reason  string `json:"reason,omitempty"`
	}{reason == "", reason})
}

// streamerID returns the signed-in account if it has a channel.
func (c *Clips) streamerID(r *http.Request) (string, error) {
	id, err := c.requireViewer(r)
	if err != nil {
		return "", err
	}
	var owns bool
	if err := c.db.QueryRow(r.Context(), "SELECT role IN ('streamer', 'admin') FROM users WHERE id = $1", id).Scan(&owns); err != nil {
		return "", err
	}
	if !owns {
		return "", &httpError{http.StatusForbidden, "only a streamer has clip settings"}
	}
	return id, nil
}

// settings answers GET and PUT /api/channel/clip-settings for the signed-in streamer's channel.
func (c *Clips) settings(w http.ResponseWriter, r *http.Request) {
	userID, err := c.streamerID(r)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	s := defaultClipSettings
	if r.Method == http.MethodPut {
		if mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType != "application/json" {
			c.vod.fail(w, r, &httpError{http.StatusUnsupportedMediaType, "send application/json"})
			return
		}
		switch {
		case json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&s) != nil:
			err = &httpError{http.StatusBadRequest, "invalid JSON body"}
		case s.Who != clipsForEveryone && s.Who != clipsForFollowers && s.Who != clipsForModerators:
			err = &httpError{http.StatusBadRequest, "who: need everyone, followers or moderators"}
		case s.FollowDays < 0 || s.FollowDays > maxFollowDays:
			err = &httpError{http.StatusBadRequest, fmt.Sprintf("follow_days: need 0 to %d", maxFollowDays)}
		default:
			_, err = c.db.Exec(r.Context(), `INSERT INTO clip_settings (user_id, enabled, who, follow_days) VALUES ($1, $2, $3, $4)
				ON CONFLICT (user_id) DO UPDATE SET enabled = $2, who = $3, follow_days = $4`,
				userID, s.Enabled, s.Who, s.FollowDays)
		}
	} else {
		err = c.db.QueryRow(r.Context(), "SELECT enabled, who, follow_days FROM clip_settings WHERE user_id = $1",
			userID).Scan(&s.Enabled, &s.Who, &s.FollowDays)
		if errors.Is(err, pgx.ErrNoRows) {
			err = nil
		}
	}
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	respond(w, s)
}
