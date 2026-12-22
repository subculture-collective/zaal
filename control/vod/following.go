package vod

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/subculture-collective/zaal/control/internal/s3"
	"github.com/subculture-collective/zaal/control/internal/watchurl"
)

// followingListed is how many videos GET /api/following/videos returns.
const followingListed = 48

// FollowingVideo is one recording or clip in GET /api/following/videos.
type FollowingVideo struct {
	// Kind is "recording" or "clip".
	Kind string `json:"kind"`
	// ID is the recording's name or the clip's ID.
	ID        string `json:"id"`
	Broadcast string `json:"broadcast"`
	// Channel is the display name of the channel's streamer.
	Channel string `json:"channel"`
	// Title is what the stream's channel said when the recording was first
	// listed, or what the clip's creator named it; empty when none was set.
	Title    string `json:"title"`
	Category string `json:"category,omitempty"`
	// By is the display name of the viewer who made a clip.
	By string `json:"by,omitempty"`
	// At is the list's sort key: when a recording began (its first frame's
	// capture time, or the time in its name) and when a clip was made.
	At         time.Time `json:"at"`
	DurationMS int64     `json:"duration_ms"`
	Views      int       `json:"views"`
	// Page is where the video plays.
	Page string `json:"page"`
}

// followingVideos answers GET /api/following/videos: the newest finished
// recordings and clips of the channels the signed-in viewer follows, mixed and
// newest first by At, at most followingListed. Recordings come from the stats
// table, which has a row for each one a list or a play has seen (the watch page
// lists a stream's recording while it is live), so a recording nobody has
// listed is not here yet; reading the bucket for every followed channel would
// cost a request per channel. Clips that are gone, deleted or hidden by a
// report are left out. Signed out answers 401.
func (c *Clips) followingVideos(w http.ResponseWriter, r *http.Request) {
	h := c.vod
	userID, err := c.viewer(r)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if userID == "" {
		h.fail(w, r, &httpError{http.StatusUnauthorized, "sign in first"})
		return
	}
	if h.store == nil || h.stats == nil {
		h.fail(w, r, &httpError{http.StatusServiceUnavailable, "recordings are not configured"})
		return
	}
	// The recordings read the bucket, so this is limited per viewer.
	if ok, wait := h.limit.Allow(userID, h.now()); !ok {
		w.Header().Set("Retry-After", fmt.Sprint(int(math.Ceil(wait.Seconds()))))
		h.fail(w, r, &httpError{http.StatusTooManyRequests, "too many requests"})
		return
	}
	videos, err := c.followedClips(r, userID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	recordings, err := c.followedRecordings(r, userID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	videos = append(videos, recordings...)
	slices.SortFunc(videos, func(a, b FollowingVideo) int {
		return cmp.Or(b.At.Compare(a.At), cmp.Compare(a.Kind, b.Kind), cmp.Compare(a.ID, b.ID))
	})
	if len(videos) > followingListed {
		videos = videos[:followingListed]
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]any{"videos": videos})
}

// followedClips selects the newest visible clips of the viewer's followed channels.
func (c *Clips) followedClips(r *http.Request, userID string) ([]FollowingVideo, error) {
	rows, err := c.db.Query(r.Context(), `SELECT c.id, c.broadcast, ch.name, u.name, c.duration_ms, c.created_at, c.views,
			coalesce(c.category, ''), c.title
		FROM follows f
		JOIN users ch ON ch.id = f.channel_id AND ch.role IN ('streamer', 'admin')
		JOIN clips c ON c.broadcast = lower(ch.name) || '.hang'
		JOIN users u ON u.id = c.user_id
		WHERE f.follower_id = $1 AND c.gone_at IS NULL AND c.hidden_at IS NULL
		ORDER BY c.created_at DESC, c.id LIMIT $2`, userID, followingListed)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	videos := []FollowingVideo{}
	for rows.Next() {
		video := FollowingVideo{Kind: "clip"}
		if err := rows.Scan(&video.ID, &video.Broadcast, &video.Channel, &video.By, &video.DurationMS, &video.At,
			&video.Views, &video.Category, &video.Title); err != nil {
			return nil, err
		}
		video.Page = "/clips/" + video.ID
		videos = append(videos, video)
	}
	return videos, rows.Err()
}

// followedRecordings selects the viewer's followed channels' newest recordings from the stats
// table and keeps those that are finished in the bucket, at most followingListed.
func (c *Clips) followedRecordings(r *http.Request, userID string) ([]FollowingVideo, error) {
	h := c.vod
	// Each channel's newest, so one with many recordings does not crowd out the rest; twice the
	// page overall, so recordings that are live or gone do not leave it short.
	rows, err := c.db.Query(r.Context(), `SELECT ch.name, s.broadcast, s.recording, s.views, coalesce(s.title, ''), coalesce(s.category, '')
		FROM follows f
		JOIN users ch ON ch.id = f.channel_id AND ch.role IN ('streamer', 'admin')
		CROSS JOIN LATERAL (SELECT broadcast, recording, views, title, category FROM recording_stats
			WHERE broadcast = lower(ch.name) || '.hang' AND hidden_at IS NULL AND deleted_at IS NULL
			ORDER BY recording DESC LIMIT $2) s
		WHERE f.follower_id = $1
		ORDER BY s.recording DESC, s.broadcast LIMIT $3`, userID, followingListed, 2*followingListed)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	videos := []FollowingVideo{}
	for rows.Next() && len(videos) < followingListed {
		video := FollowingVideo{Kind: "recording"}
		if err := rows.Scan(&video.Channel, &video.Broadcast, &video.ID, &video.Views, &video.Title, &video.Category); err != nil {
			return nil, err
		}
		index, finished, err := h.index(r.Context(), video.Broadcast, video.ID, sourceRendition)
		var missing *httpError
		if errors.Is(err, s3.ErrNotFound) || (errors.As(err, &missing) && missing.status == http.StatusNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if !finished || len(index.Segments) == 0 {
			continue
		}
		video.At = recordingStart(video.ID, index.Segments[0].Capture)
		video.DurationMS = playable(index.Segments).Milliseconds()
		video.Page = watchurl.Path(url.Values{"broadcast": {video.Broadcast}, "recording": {video.ID}})
		videos = append(videos, video)
	}
	return videos, rows.Err()
}

// recordingStart is when a recording began: its first frame's capture time, or without a clock
// the time in its name.
func recordingStart(id string, capture *time.Time) time.Time {
	if capture != nil {
		return capture.UTC()
	}
	// The name is the capture time of presentation time zero, such as 20261205T211135.123456Z.
	if t, err := time.Parse("20060102T150405Z", id); err == nil {
		return t
	}
	return time.Time{}
}
