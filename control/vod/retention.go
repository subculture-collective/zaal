package vod

// How long a channel keeps its past broadcasts (#786). Its streamer chooses 7, 14 or 60 days, or
// until they delete them, which is also what a channel that chose nothing gets. Once a day,
// recordings past the limit are deleted as their streamer would delete them (manage.go), so clips
// keep playing. A recording with highlights is left alone.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"mime"
	"net/http"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/s3"
)

const (
	// platformDays is the bucket's lifecycle rule (#61, #127), which removes every recording,
	// whatever its channel chose. Nothing here sets that rule, so change the two together.
	platformDays = 30
	// retentionGrace is how long after a limit is chosen nothing is deleted under it, so that a
	// wrong choice can be taken back.
	retentionGrace = 24 * time.Hour
)

// retentionDays are the limits a channel may choose, in days; 0 keeps recordings until deleted.
var retentionDays = []int{0, 7, 14, 60}

// retention is one channel's limit.
type retention struct {
	days  int
	since time.Time
}

// due is when the channel's own limit deletes a recording the recorder last wrote at written.
func (p retention) due(written time.Time) time.Time {
	limit := written.Add(time.Duration(p.days) * 24 * time.Hour)
	if first := p.since.Add(retentionGrace); limit.Before(first) {
		return first
	}
	return limit
}

// removal is when a recording the recorder last wrote at written goes, by the channel's limit or
// the bucket's rule, and whether its highlights are what keep it past the channel's limit.
func (p retention) removal(written time.Time, highlighted bool) (at time.Time, kept bool) {
	at = written.Add(platformDays * 24 * time.Hour)
	if p.days == 0 || !p.due(written).Before(at) {
		return at, false
	}
	if highlighted {
		return at, true
	}
	return p.due(written), false
}

// written is when the recorder last wrote a recording's source index. It is the bucket's clock,
// which a publisher's cannot skew, unlike the recording's name and capture times. It is zero for
// a recording with no index yet.
func (h *Handler) written(ctx context.Context, broadcast, recording string) (time.Time, error) {
	key := h.prefix + broadcast + "/" + recording + "/" + sourceRendition + "/index.json"
	header, err := h.store.Head(ctx, key)
	if errors.Is(err, s3.ErrNotFound) {
		return time.Time{}, nil
	}
	if err != nil {
		return time.Time{}, err
	}
	at, err := http.ParseTime(header.Get("Last-Modified"))
	if err != nil {
		return time.Time{}, fmt.Errorf("%s: no Last-Modified: %w", key, err)
	}
	return at, nil
}

// highlighted returns a stream's recordings that have highlights.
func (h *Handler) highlighted(ctx context.Context, broadcast string) (map[string]bool, error) {
	rows, err := h.stats.db.Query(ctx, "SELECT DISTINCT recording FROM highlights WHERE broadcast = $1", broadcast)
	if err != nil {
		return nil, err
	}
	names, err := pgx.CollectRows(rows, pgx.RowTo[string])
	found := map[string]bool{}
	for _, name := range names {
		found[name] = true
	}
	return found, err
}

// Expire deletes every recording that is past its channel's limit. One channel's failure does
// not stop the others.
func (h *Handler) Expire(ctx context.Context) error {
	if h.store == nil || h.stats == nil {
		return nil
	}
	rows, err := h.stats.db.Query(ctx, `SELECT lower(u.name) || '.hang', p.days, p.since
		FROM recording_retention p JOIN users u ON u.id = p.user_id
		WHERE p.days > 0 AND u.role IN ('streamer', 'admin') ORDER BY 1`)
	if err != nil {
		return err
	}
	type channelLimit struct {
		broadcast string
		retention
	}
	channels, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (c channelLimit, err error) {
		err = row.Scan(&c.broadcast, &c.days, &c.since)
		return c, err
	})
	if err != nil {
		return err
	}
	var failed []error
	deleted := 0
	for _, c := range channels {
		n, err := h.expire(ctx, c.broadcast, c.retention)
		deleted += n
		if err != nil {
			failed = append(failed, fmt.Errorf("%s: %w", c.broadcast, err))
		}
	}
	log.Printf("vod: retention: deleted %d recordings; %d channels have a limit", deleted, len(channels))
	return errors.Join(failed...)
}

// expire deletes one stream's recordings that are past its limit and returns how many.
func (h *Handler) expire(ctx context.Context, broadcast string, limit retention) (int, error) {
	// All of them, not the newest MaxListed the list shows.
	names, err := h.store.Folders(ctx, h.prefix+broadcast+"/")
	if err != nil {
		return 0, err
	}
	marks, err := h.marks(ctx, broadcast)
	if err != nil {
		return 0, err
	}
	deleted := 0
	for _, name := range names {
		if !recordingName.MatchString(name) || marks[name].deleted {
			continue
		}
		written, err := h.written(ctx, broadcast, name)
		if err != nil {
			return deleted, err
		}
		// A recording in progress was written within the last minute or so, far inside any
		// limit. One with no index is left to the bucket's rule.
		if written.IsZero() {
			continue
		}
		// The channel's own limit, not removal's: what the bucket's rule deletes is left to it.
		if h.now().Before(limit.due(written)) {
			continue
		}
		// Highlights are looked for as the recording is marked, so one saved just now counts.
		marked, err := h.markDeleted(ctx, broadcast, name, true)
		if err != nil {
			return deleted, err
		}
		if !marked {
			continue
		}
		deleted++
		log.Printf("vod: retention: delete %s/%s, last written %s, past %d days",
			broadcast, name, written.UTC().Format(time.RFC3339), limit.days)
		h.uncache(broadcast, name)
		// Here rather than in the background, one recording at a time. Clips.Sweep finishes
		// what fails.
		if _, err := h.purge(ctx, broadcast, name); err != nil {
			return deleted, err
		}
	}
	return deleted, nil
}

// RunRetention runs Expire once a day until ctx ends, first an hour after it starts.
func (h *Handler) RunRetention(ctx context.Context) {
	tick := time.NewTicker(time.Hour)
	defer tick.Stop()
	var done string
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		today := h.now().UTC().Format(time.DateOnly)
		if today == done {
			continue
		}
		if err := h.Expire(ctx); err != nil {
			log.Printf("vod: retention: %v", err) // tried again in an hour
			continue
		}
		done = today
	}
}

type recordingRemoval struct {
	At time.Time `json:"at"`
	// Highlighted is set when highlights keep the recording past the channel's limit.
	Highlighted bool `json:"highlighted,omitempty"`
}

// retentionSettings answers GET and PUT /api/channel/recording-retention for the signed-in
// streamer: their limit, and when each of their listed recordings will be removed.
func (h *Handler) retentionSettings(w http.ResponseWriter, r *http.Request) {
	if h.store == nil || h.stats == nil {
		h.fail(w, r, &httpError{http.StatusServiceUnavailable, "recordings are not configured"})
		return
	}
	u, err := h.viewer(r)
	switch {
	case err != nil:
	case u == nil:
		err = &httpError{http.StatusUnauthorized, "sign in first"}
	case u.Role != auth.Streamer && u.Role != auth.Admin:
		err = &httpError{http.StatusForbidden, "only a streamer has recordings"}
	}
	if err == nil && r.Method == http.MethodPut {
		err = h.setRetention(w, r, u.ID)
	}
	var limit retention
	if err == nil {
		err = h.stats.db.QueryRow(r.Context(), "SELECT days, since FROM recording_retention WHERE user_id = $1",
			u.ID).Scan(&limit.days, &limit.since)
		if errors.Is(err, pgx.ErrNoRows) {
			err = nil
		}
	}
	var removals map[string]recordingRemoval
	if err == nil {
		removals, err = h.removals(r.Context(), auth.Broadcast(u.Name), limit)
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(struct {
		Days         int                         `json:"days"`
		PlatformDays int                         `json:"platform_days"`
		Recordings   map[string]recordingRemoval `json:"recordings"`
	}{limit.days, platformDays, removals})
}

func (h *Handler) setRetention(w http.ResponseWriter, r *http.Request, userID string) error {
	var req struct {
		Days *int `json:"days"`
	}
	if mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType != "application/json" {
		return &httpError{http.StatusUnsupportedMediaType, "send application/json"}
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil {
		return &httpError{http.StatusBadRequest, "invalid JSON body"}
	}
	if req.Days == nil || !slices.Contains(retentionDays, *req.Days) {
		return &httpError{http.StatusBadRequest, "days: need 0, 7, 14 or 60"}
	}
	// Saving the same limit again does not start the day's grace again.
	_, err := h.stats.db.Exec(r.Context(), `INSERT INTO recording_retention (user_id, days, since) VALUES ($1, $2, $3)
		ON CONFLICT (user_id) DO UPDATE SET days = $2,
			since = CASE WHEN recording_retention.days = $2 THEN recording_retention.since ELSE $3 END`,
		userID, *req.Days, h.now())
	if err == nil {
		log.Printf("vod: user %s keeps recordings for %d days", userID, *req.Days)
	}
	return err
}

// removals says when each recording on the streamer's list will be removed.
func (h *Handler) removals(ctx context.Context, broadcast string, limit retention) (map[string]recordingRemoval, error) {
	marks, err := h.marks(ctx, broadcast)
	if err != nil {
		return nil, err
	}
	names, err := h.recordings(ctx, broadcast, func(id string) bool { return marks[id].deleted })
	if err != nil {
		return nil, err
	}
	highlighted, err := h.highlighted(ctx, broadcast)
	if err != nil {
		return nil, err
	}
	found := map[string]recordingRemoval{}
	for _, name := range names {
		written, err := h.written(ctx, broadcast, name)
		if err != nil {
			return nil, err
		}
		if written.IsZero() {
			continue
		}
		at, kept := limit.removal(written, highlighted[name])
		found[name] = recordingRemoval{at, kept}
	}
	return found, nil
}
