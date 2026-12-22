package vod

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/internal/s3"
	"github.com/subculture-collective/zaal/control/session"
)

// What anyone may see of one recording or clip, for link previews (control/card). Neither
// counts as a view.

// Public returns a finished recording's title, category and poster, or nil if there is none.
// The address may be invented, so the bucket is asked only about recordings that were listed or
// played before, which have a row.
func (h *Handler) Public(ctx context.Context, broadcast, id string) (*Recording, error) {
	if h.store == nil || h.stats == nil || !session.ValidBroadcast(broadcast) || !recordingName.MatchString(id) {
		return nil, nil
	}
	recording := Recording{ID: id, Broadcast: broadcast, Poster: recordingPosterURL(broadcast, id)}
	err := h.stats.db.QueryRow(ctx, `SELECT coalesce(title, ''), coalesce(category, '') FROM recording_stats
		WHERE broadcast = $1 AND recording = $2 AND hidden_at IS NULL AND deleted_at IS NULL`, broadcast, id).Scan(&recording.Title, &recording.Category)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// The index can be megabytes and, once read, is remembered for a day after the recording is
	// deleted. Its age answers both questions, except just after the stream ends.
	header, err := h.store.Head(ctx, h.prefix+broadcast+"/"+id+"/"+sourceRendition+"/index.json")
	if errors.Is(err, s3.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if modified, err := http.ParseTime(header.Get("Last-Modified")); err != nil || h.now().Sub(modified) <= staleAfter {
		_, err := h.finishedIndex(ctx, broadcast, id, sourceRendition)
		if missing(err) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
	}
	// A recording is named by when it started.
	if started, err := time.Parse("20060102T150405.999999999Z", id); err == nil {
		recording.StartedAt = &started
	}
	return &recording, nil
}

// Public returns a clip that a signed-out visitor may open, or nil.
func (c *Clips) Public(ctx context.Context, id string) (*Clip, error) {
	if c.vod.store == nil {
		return nil, nil
	}
	clip, stored, err := c.load(ctx, id)
	if missing(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if stored.hidden || len(stored.renditions[0].Parts) == 0 {
		return nil, nil
	}
	if c.vod.now().Sub(stored.checkedAt) > checkOnOpen {
		present, err := c.check(ctx, clip.ID, clip.Broadcast, clip.Recording, stored.renditions)
		if err != nil || !present {
			return nil, err
		}
	}
	return clip, nil
}

// missing reports whether err says that something is not there, rather than cannot be read.
func missing(err error) bool {
	var known *httpError
	return errors.As(err, &known)
}
