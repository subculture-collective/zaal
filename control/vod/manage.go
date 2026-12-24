package vod

// What a streamer does with their own recordings (#765): rename, hide and delete. A hidden
// recording plays only for them and admins. Deleting removes its objects from the bucket, but
// not those that clips still play: a clip copies no media.

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/channel"
)

const (
	// purgeTimeout is how long removing a deleted recording's objects may run after the
	// request that asked for it. Sweep finishes what it did not.
	purgeTimeout = 30 * time.Minute
	// purgeSettle is how long after a deletion the bucket is still looked at, for what the
	// recorder was writing as the broadcast ended.
	purgeSettle = time.Hour
)

// recordingMark is what the streamer has done to a recording.
type recordingMark struct{ hidden, deleted bool }

// WithUsers lets the streamer of a recording's channel manage it, and them and admins play it
// while it is hidden. Without it, nobody can.
func (h *Handler) WithUsers(user func(*http.Request) (*auth.User, error)) *Handler {
	h.user = user
	return h
}

var errNoRecording = &httpError{http.StatusNotFound, "no such recording"}

// marks returns the recordings of a stream that are hidden or deleted.
func (h *Handler) marks(ctx context.Context, broadcast string) (map[string]recordingMark, error) {
	if h.stats == nil {
		return nil, nil
	}
	rows, err := h.stats.db.Query(ctx, `SELECT recording, hidden_at IS NOT NULL, deleted_at IS NOT NULL
		FROM recording_stats WHERE broadcast = $1 AND (hidden_at IS NOT NULL OR deleted_at IS NOT NULL)`, broadcast)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	marks := map[string]recordingMark{}
	for rows.Next() {
		var id string
		var mark recordingMark
		if err := rows.Scan(&id, &mark.hidden, &mark.deleted); err != nil {
			return nil, err
		}
		marks[id] = mark
	}
	return marks, rows.Err()
}

func (h *Handler) mark(ctx context.Context, broadcast, recording string) (recordingMark, error) {
	var mark recordingMark
	if h.stats == nil {
		return mark, nil
	}
	err := h.stats.db.QueryRow(ctx, `SELECT hidden_at IS NOT NULL, deleted_at IS NOT NULL FROM recording_stats
		WHERE broadcast = $1 AND recording = $2`, broadcast, recording).Scan(&mark.hidden, &mark.deleted)
	if errors.Is(err, pgx.ErrNoRows) {
		err = nil
	}
	return mark, err
}

// viewer is the signed-in account, or nil.
func (h *Handler) viewer(r *http.Request) (*auth.User, error) {
	if h.user == nil {
		return nil, nil
	}
	return h.user(r)
}

// ownsStream reports whether broadcast is the user's own channel.
func ownsStream(u *auth.User, broadcast string) bool {
	return (u.Role == auth.Streamer || u.Role == auth.Admin) && auth.Broadcast(u.Name) == broadcast
}

// seesHidden reports whether the request is from the streamer of broadcast or an admin.
func (h *Handler) seesHidden(r *http.Request, broadcast string) (bool, error) {
	u, err := h.viewer(r)
	if err != nil || u == nil {
		return false, err
	}
	return u.Role == auth.Admin || ownsStream(u, broadcast), nil
}

// access refuses a deleted recording, and a hidden one to all but its streamer and admins,
// with the answer for one that never was. For those two it marks the answer's header as theirs
// alone, so no shared cache hands it to the next viewer.
func (h *Handler) access(header http.Header, r *http.Request, broadcast, recording string) error {
	mark, err := h.mark(r.Context(), broadcast, recording)
	if err != nil || mark == (recordingMark{}) {
		return err
	}
	if !mark.deleted {
		allowed, err := h.seesHidden(r, broadcast)
		if err != nil {
			return err
		}
		if allowed {
			header.Set("Cache-Control", "private, no-store")
			return nil
		}
	}
	return errNoRecording
}

// cacheFor sets how long a response may be kept, unless access already kept it private.
func cacheFor(w http.ResponseWriter, value string) {
	if w.Header().Get("Cache-Control") == "" {
		w.Header().Set("Cache-Control", value)
	}
}

// clipParts joins each clip of a recording ($1, $2) that still plays to the parts it plays:
// r is a rendition and p one of its parts.
const clipParts = ` FROM clips c, jsonb_array_elements(c.renditions) r, jsonb_array_elements(r->'parts') p
	WHERE c.broadcast = $1 AND c.recording = $2 AND c.gone_at IS NULL`

// clipped reports whether a clip still plays this file, which then stays readable however its
// recording is marked.
func (h *Handler) clipped(ctx context.Context, broadcast, recording, rendition, file string) (bool, error) {
	if h.stats == nil {
		return false, nil
	}
	var found bool
	err := h.stats.db.QueryRow(ctx, `SELECT EXISTS (SELECT`+clipParts+` AND r->>'name' = $3 AND $4 IN (p->>'uri', p->>'init'))`,
		broadcast, recording, rendition, file).Scan(&found)
	return found, err
}

// manage answers PATCH and DELETE /api/vods/{broadcast}/{recording} for the channel's
// streamer: PATCH takes {"title": "...", "hidden": true}, either or both.
func (h *Handler) manage(w http.ResponseWriter, r *http.Request) {
	if h.store == nil || h.stats == nil {
		h.fail(w, r, &httpError{http.StatusServiceUnavailable, "recordings are not configured"})
		return
	}
	broadcast, recording, err := pathParts(r)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	user, err := h.streamerOf(r, broadcast)
	var change struct {
		Title  *string `json:"title"`
		Hidden *bool   `json:"hidden"`
	}
	if err == nil && r.Method == http.MethodPatch {
		if mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType != "application/json" {
			err = &httpError{http.StatusUnsupportedMediaType, "send application/json"}
		} else if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&change) != nil {
			err = &httpError{http.StatusBadRequest, "invalid JSON body"}
		} else if change.Title != nil {
			*change.Title = strings.TrimSpace(*change.Title)
			err = checkRecordingTitle(*change.Title)
		}
	}
	if err == nil {
		err = h.finishedForManaging(r.Context(), broadcast, recording)
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if r.Method == http.MethodDelete {
		err = h.delete(r.Context(), broadcast, recording)
	} else {
		ctx := r.Context()
		err = whileKept(ctx, h.stats.db, broadcast, recording, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO recording_stats (broadcast, recording, title, hidden_at)
				VALUES ($1, $2, $3, CASE WHEN $4::boolean THEN $5::timestamptz END)
				ON CONFLICT (broadcast, recording) DO UPDATE SET
					title = coalesce($3, recording_stats.title),
					hidden_at = CASE $4::boolean WHEN true THEN coalesce(recording_stats.hidden_at, $5) WHEN false THEN NULL
						ELSE recording_stats.hidden_at END`,
				broadcast, recording, change.Title, change.Hidden, h.now())
			if err == nil && change.Hidden != nil && *change.Hidden {
				_, err = tx.Exec(ctx, takeBack+"broadcast = $1 AND recording = $2 AND state NOT IN ('processing', 'done')", broadcast, recording)
			}
			return err
		})
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	log.Printf("vod: user %s: %s %s/%s", user, r.Method, broadcast, recording)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func checkRecordingTitle(title string) error {
	switch {
	case title == "":
		return &httpError{http.StatusBadRequest, "title: must not be empty"}
	case utf8.RuneCountInString(title) > channel.MaxTitle:
		return &httpError{http.StatusBadRequest, "title: at most 140 characters"}
	case strings.ContainsFunc(title, unicode.IsControl):
		return &httpError{http.StatusBadRequest, "title: no control characters"}
	}
	return nil
}

// finishedForManaging refuses a recording that is not there, or that the recorder is still
// writing.
func (h *Handler) finishedForManaging(ctx context.Context, broadcast, recording string) error {
	mark, err := h.mark(ctx, broadcast, recording)
	if err != nil {
		return err
	}
	if mark.deleted {
		return errNoRecording
	}
	p, err := h.playback(ctx, broadcast, recording, sourceRendition)
	if err != nil {
		return err
	}
	if p.live {
		return &httpError{http.StatusConflict, "this broadcast is still being recorded; try again when it has ended"}
	}
	return nil
}

// lockRecording holds, until tx ends, whatever else would delete, highlight or clip the
// recording, so that none of those acts on what another has just changed.
func lockRecording(ctx context.Context, tx pgx.Tx, broadcast, recording string) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", broadcast+"/"+recording)
	return err
}

// whileKept runs fn, which adds something cut from a recording, unless the recording has been
// deleted, and holds off a deletion until fn's work is committed.
func whileKept(ctx context.Context, db *pgxpool.Pool, broadcast, recording string, fn func(pgx.Tx) error) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if err := lockRecording(ctx, tx, broadcast, recording); err != nil {
			return err
		}
		var deleted bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM recording_stats
			WHERE broadcast = $1 AND recording = $2 AND deleted_at IS NOT NULL)`, broadcast, recording).Scan(&deleted); err != nil {
			return err
		}
		if deleted {
			return errNoRecording
		}
		return fn(tx)
	})
}

// markDeleted takes a recording off every list at once and removes its highlights, which would
// have nothing left to play. With keepNeeded, one that has highlights, or that YouTube has not
// taken yet, is left as it is, and it reports false.
func (h *Handler) markDeleted(ctx context.Context, broadcast, recording string, keepNeeded bool) (bool, error) {
	marked := false
	err := pgx.BeginFunc(ctx, h.stats.db, func(tx pgx.Tx) error {
		if err := lockRecording(ctx, tx, broadcast, recording); err != nil {
			return err
		}
		if keepNeeded {
			var needed bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT FROM highlights WHERE broadcast = $1 AND recording = $2)
				OR EXISTS (SELECT FROM youtube_uploads WHERE broadcast = $1 AND recording = $2 AND state IN ('waiting', 'uploading', 'processing'))`,
				broadcast, recording).Scan(&needed); err != nil || needed {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO recording_stats (broadcast, recording, deleted_at) VALUES ($1, $2, $3)
			ON CONFLICT (broadcast, recording) DO UPDATE SET deleted_at = $3, title = NULL`, broadcast, recording, h.now()); err != nil {
			return err
		}
		marked = true
		if _, err := tx.Exec(ctx, dropUpload, broadcast, recording); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, "DELETE FROM highlights WHERE broadcast = $1 AND recording = $2", broadcast, recording)
		return err
	})
	return marked && err == nil, err
}

// delete takes a recording off every list at once, then removes its objects from the bucket.
func (h *Handler) delete(ctx context.Context, broadcast, recording string) error {
	if _, err := h.markDeleted(ctx, broadcast, recording, false); err != nil {
		return err
	}
	h.uncache(broadcast, recording)
	// A long recording is thousands of objects: the streamer need not wait for them.
	ctx = context.WithoutCancel(ctx)
	h.spawn(func() {
		ctx, cancel := context.WithTimeout(ctx, purgeTimeout)
		defer cancel()
		if _, err := h.purge(ctx, broadcast, recording); err != nil {
			log.Printf("vod: delete %s/%s: %v", broadcast, recording, err)
		}
	})
	return nil
}

// uncache drops what is kept of a deleted recording: what was read of it, and its poster.
func (h *Handler) uncache(broadcast, recording string) {
	h.forget(broadcast, recording)
	if h.posters.dir == "" {
		return
	}
	if err := os.Remove(filepath.Join(h.posters.dir, "recordings", broadcast, recording+".jpg")); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("vod: remove the poster of %s/%s: %v", broadcast, recording, err)
	}
}

// forget drops what is remembered of a recording.
func (h *Handler) forget(broadcast, recording string) {
	folder := h.prefix + broadcast + "/" + recording + "/"
	h.mu.Lock()
	defer h.mu.Unlock()
	for key := range h.cache {
		if strings.Contains(key, folder) || key == "folders "+h.prefix+broadcast+"/" {
			delete(h.cache, key)
		}
	}
}

// purge deletes a deleted recording's objects, except those its clips play, and returns how
// many it left for them.
func (h *Handler) purge(ctx context.Context, broadcast, recording string) (int, error) {
	folder := h.prefix + broadcast + "/" + recording + "/"
	keys, err := h.store.List(ctx, folder)
	if err != nil {
		return 0, err
	}
	// Read after the list, so a clip made meanwhile keeps its media.
	rows, err := h.stats.db.Query(ctx, `SELECT DISTINCT r->>'name', p->>'uri', p->>'init'`+clipParts, broadcast, recording)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	keep := map[string]bool{}
	for rows.Next() {
		var rendition, uri, init string
		if err := rows.Scan(&rendition, &uri, &init); err != nil {
			return 0, err
		}
		keep[folder+rendition+"/"+uri], keep[folder+rendition+"/"+init] = true, true
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	kept := 0
	for _, key := range keys {
		if keep[key] {
			kept++
		} else if err := h.store.Delete(ctx, key); err != nil {
			return 0, err
		}
	}
	return kept, nil
}

// purgeDeleted goes back to the deleted recordings that may still hold objects: a purge that
// did not finish, or media kept for clips that are gone now. Clips.Sweep runs it.
func (h *Handler) purgeDeleted(ctx context.Context) error {
	if h.stats == nil {
		return nil
	}
	rows, err := h.stats.db.Query(ctx, `SELECT broadcast, recording, deleted_at FROM recording_stats
		WHERE deleted_at IS NOT NULL AND purged_at IS NULL`)
	if err != nil {
		return err
	}
	type due struct {
		broadcast, recording string
		at                   time.Time
	}
	found, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (d due, err error) {
		err = row.Scan(&d.broadcast, &d.recording, &d.at)
		return d, err
	})
	if err != nil {
		return err
	}
	for _, d := range found {
		kept, err := h.purge(ctx, d.broadcast, d.recording)
		if err != nil {
			return err
		}
		if kept == 0 && h.now().Sub(d.at) > purgeSettle {
			if _, err := h.stats.db.Exec(ctx, "UPDATE recording_stats SET purged_at = $3 WHERE broadcast = $1 AND recording = $2",
				d.broadcast, d.recording, h.now()); err != nil {
				return err
			}
		}
	}
	return nil
}
