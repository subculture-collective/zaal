package vod

// Highlights (#784): a longer stretch of a recording than a clip, which the channel's streamer
// marks, names and keeps on the videos tab. It copies no media: it is the recording's ID and
// two positions in its playlist, so it goes when the recording does.

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/session"
)

const (
	// MaxHighlight is the longest highlight.
	MaxHighlight = 2 * time.Hour
	minHighlight = time.Second
)

// Highlight is a stretch of a finished recording.
type Highlight struct {
	ID        string    `json:"id"`
	Broadcast string    `json:"broadcast"`
	Recording string    `json:"recording"`
	Title     string    `json:"title"`
	StartMS   int64     `json:"start_ms"`
	EndMS     int64     `json:"end_ms"`
	CreatedAt time.Time `json:"created_at"`
	Poster    string    `json:"poster"`
	// Hidden is set when the recording is hidden, which lists the highlight only to its
	// streamer and admins.
	Hidden bool `json:"hidden,omitempty"`
}

func (h *Handler) highlightRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/highlights", h.listHighlights)
	protect := http.NewCrossOriginProtection()
	mux.Handle("POST /api/highlights", protect.Handler(http.HandlerFunc(h.createHighlight)))
	mux.Handle("DELETE /api/highlights/{id}", protect.Handler(http.HandlerFunc(h.deleteHighlight)))
}

var errNoHighlights = &httpError{http.StatusServiceUnavailable, "recordings are not configured"}

// listHighlights answers GET /api/highlights?broadcast=NAME with the highlights whose recording
// is still in the bucket, newest first.
func (h *Handler) listHighlights(w http.ResponseWriter, r *http.Request) {
	if h.store == nil || h.stats == nil {
		h.fail(w, r, errNoHighlights)
		return
	}
	broadcast := r.URL.Query().Get("broadcast")
	if !session.ValidBroadcast(broadcast) {
		h.fail(w, r, &httpError{http.StatusBadRequest, "broadcast: need a name such as alice.hang"})
		return
	}
	if ok, wait := h.limit.Allow(h.clientIP(r), h.now()); !ok {
		w.Header().Set("Retry-After", fmt.Sprint(int(math.Ceil(wait.Seconds()))))
		h.fail(w, r, &httpError{http.StatusTooManyRequests, "too many requests"})
		return
	}
	found, err := h.highlights(r, broadcast)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]any{"highlights": found})
}

func (h *Handler) highlights(r *http.Request, broadcast string) ([]Highlight, error) {
	ctx := r.Context()
	rows, err := h.stats.db.Query(ctx, `SELECT id, broadcast, recording, title, start_ms, end_ms, created_at
		FROM highlights WHERE broadcast = $1 ORDER BY created_at DESC, id`, broadcast)
	if err != nil {
		return nil, err
	}
	all, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (p Highlight, err error) {
		err = row.Scan(&p.ID, &p.Broadcast, &p.Recording, &p.Title, &p.StartMS, &p.EndMS, &p.CreatedAt)
		return p, err
	})
	found := []Highlight{}
	if err != nil || len(all) == 0 {
		return found, err
	}
	marks, err := h.marks(ctx, broadcast)
	if err != nil {
		return nil, err
	}
	// Every recording still there, however old: the bucket's rule deletes them without telling.
	folders, err := h.folders(ctx, h.prefix+broadcast+"/")
	if err != nil {
		return nil, err
	}
	var owner, asked bool
	for _, p := range all {
		mark := marks[p.Recording]
		if mark.deleted || !slices.Contains(folders, p.Recording) {
			continue
		}
		if mark.hidden {
			// The session is read only when there is something to hide.
			if !asked {
				if owner, err = h.seesHidden(r, broadcast); err != nil {
					return nil, err
				}
				asked = true
			}
			if !owner {
				continue
			}
			p.Hidden = true
		}
		p.Poster = recordingPosterURL(broadcast, p.Recording)
		found = append(found, p)
	}
	return found, nil
}

// createHighlight answers POST /api/highlights for the channel's streamer.
func (h *Handler) createHighlight(w http.ResponseWriter, r *http.Request) {
	if h.store == nil || h.stats == nil {
		h.fail(w, r, errNoHighlights)
		return
	}
	var req Highlight
	err := readJSON(w, r, &req)
	if err == nil {
		req.Title = strings.TrimSpace(req.Title)
		length := time.Duration(req.EndMS-req.StartMS) * time.Millisecond
		switch {
		case !session.ValidBroadcast(req.Broadcast) || !recordingName.MatchString(req.Recording):
			err = errNoRecording
		case req.StartMS < 0:
			err = &httpError{http.StatusBadRequest, "start_ms: need 0 or more"}
		case req.EndMS <= req.StartMS || length < minHighlight:
			err = &httpError{http.StatusBadRequest, "the end must be at least a second after the start"}
		case length > MaxHighlight:
			err = &httpError{http.StatusBadRequest, "a highlight is at most 2 hours"}
		default:
			err = checkRecordingTitle(req.Title)
		}
	}
	if err == nil {
		_, err = h.streamerOf(r, req.Broadcast)
	}
	if err == nil {
		err = h.finishedForManaging(r.Context(), req.Broadcast, req.Recording)
	}
	var index *Index
	if err == nil {
		index, err = h.finishedIndex(r.Context(), req.Broadcast, req.Recording, sourceRendition)
	}
	if err == nil {
		// The page shows lengths rounded to the second, so an end typed from one may run
		// just past the recording's.
		switch length := playable(index.Segments).Milliseconds(); {
		case req.EndMS >= length+1000 || req.StartMS >= length:
			err = &httpError{http.StatusBadRequest, "the end is past the end of the recording"}
		default:
			req.EndMS = min(req.EndMS, length)
		}
	}
	if err == nil {
		req.ID, req.CreatedAt, req.Poster, req.Hidden = rand.Text(), h.now(), recordingPosterURL(req.Broadcast, req.Recording), false
		_, err = h.stats.db.Exec(r.Context(), `INSERT INTO highlights (id, broadcast, recording, title, start_ms, end_ms, created_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)`, req.ID, req.Broadcast, req.Recording, req.Title, req.StartMS, req.EndMS, req.CreatedAt)
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	log.Printf("vod: highlight %s of %s/%s", req.ID, req.Broadcast, req.Recording)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(req)
}

// deleteHighlight answers DELETE /api/highlights/{id} for the channel's streamer. The recording
// is left as it is.
func (h *Handler) deleteHighlight(w http.ResponseWriter, r *http.Request) {
	if h.stats == nil {
		h.fail(w, r, errNoHighlights)
		return
	}
	var broadcast string
	err := h.stats.db.QueryRow(r.Context(), "SELECT broadcast FROM highlights WHERE id = $1", r.PathValue("id")).Scan(&broadcast)
	if errors.Is(err, pgx.ErrNoRows) {
		err = &httpError{http.StatusNotFound, "no such highlight"}
	}
	var user string
	if err == nil {
		user, err = h.streamerOf(r, broadcast)
	}
	if err == nil {
		_, err = h.stats.db.Exec(r.Context(), "DELETE FROM highlights WHERE id = $1", r.PathValue("id"))
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	log.Printf("vod: user %s removed highlight %s", user, r.PathValue("id"))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

// streamerOf refuses all but the streamer of broadcast, and returns their ID.
func (h *Handler) streamerOf(r *http.Request, broadcast string) (string, error) {
	u, err := h.viewer(r)
	switch {
	case err != nil:
		return "", err
	case u == nil:
		return "", &httpError{http.StatusUnauthorized, "sign in first"}
	case !ownsStream(u, broadcast):
		return "", &httpError{http.StatusForbidden, "only the channel's streamer can manage its recordings"}
	}
	return u.ID, nil
}

// dropHighlights removes a deleted recording's highlights: they have nothing left to play.
func (h *Handler) dropHighlights(ctx context.Context, broadcast, recording string) error {
	_, err := h.stats.db.Exec(ctx, "DELETE FROM highlights WHERE broadcast = $1 AND recording = $2", broadcast, recording)
	return err
}
