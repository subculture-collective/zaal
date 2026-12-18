package vod

import (
	"context"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
)

// Chapter keeps the deck item key for show notes. Viewers get only the
// public title and the position in the recording's playlist.
type Chapter struct {
	ItemID   string `json:"-"`
	Title    string `json:"title"`
	OffsetMS int64  `json:"offset_ms"`
}

// Chapters returns chapters in playback order keyed by recording ID.
func (h *Handler) Chapters(ctx context.Context, broadcast string, ids []string) (map[string][]Chapter, error) {
	rows, err := h.stats.db.Query(ctx, `SELECT recording,item_id,title,offset_ms FROM vod_chapters
 WHERE broadcast=$1 AND recording=ANY($2) ORDER BY recording,offset_ms,item_id`, broadcast, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string][]Chapter)
	for rows.Next() {
		var id string
		var c Chapter
		if err := rows.Scan(&id, &c.ItemID, &c.Title, &c.OffsetMS); err != nil {
			return nil, err
		}
		out[id] = append(out[id], c)
	}
	return out, rows.Err()
}

// RunChapters waits for the segment covering a committed play, even when
// nobody is watching. A restart can pick up unfinished marks.
func (h *Handler) RunChapters(ctx context.Context) {
	tick := time.NewTicker(liveFresh)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			if err := h.resolveChapters(ctx); err != nil && ctx.Err() == nil {
				log.Printf("vod chapters: %v", err)
			}
		}
	}
}

type mark struct {
	Item, Broadcast string
	At              time.Time
}

func (h *Handler) resolveChapters(ctx context.Context) error {
	rows, err := h.stats.db.Query(ctx, `SELECT item_id,broadcast,played_at FROM vod_chapters
 WHERE recording IS NULL ORDER BY played_at LIMIT 100`)
	if err != nil {
		return err
	}
	marks, err := pgx.CollectRows(rows, pgx.RowToStructByPos[mark])
	if err != nil {
		return err
	}
	var failures []error
	for _, m := range marks {
		if err := h.resolveChapter(ctx, m); err != nil {
			failures = append(failures, err)
		}
	}
	return errors.Join(failures...)
}

func (h *Handler) resolveChapter(ctx context.Context, m mark) error {
	if h.store != nil {
		names, err := h.recordings(ctx, m.Broadcast)
		if err != nil {
			return err
		}
		for _, id := range names {
			p, err := h.playback(ctx, m.Broadcast, id, sourceRendition)
			var missing *httpError
			if errors.As(err, &missing) && missing.status == http.StatusNotFound {
				continue
			}
			if err != nil {
				return err
			}
			segments := p.index.Segments
			// A new broadcast may have started since the play.
			if start := segments[0].Capture; start != nil && m.At.Before(*start) {
				continue
			}
			if ms, ok := chapterOffset(segments, m.At); ok {
				_, err = h.stats.db.Exec(ctx, `UPDATE vod_chapters SET recording=$2,offset_ms=$3
 WHERE item_id=$1 AND recording IS NULL`, m.Item, id, ms)
				return err
			}
			break
		}
	}
	// Offline plays and recordings with no capture clock never match.
	// Allow the recorder time to flush and cached folder listings to age out.
	if h.store == nil || h.now().Sub(m.At) > recentSegment {
		_, err := h.stats.db.Exec(ctx, `DELETE FROM vod_chapters WHERE item_id=$1 AND recording IS NULL`, m.Item)
		return err
	}
	return nil
}

// Count gaps in playlist time like writeMedia, but never place a chapter
// inside a gap or beyond the last stored frame.
func chapterOffset(segments []Segment, at time.Time) (int64, bool) {
	var elapsed float64
	for i, s := range segments {
		if s.Capture != nil && s.Timescale > 0 {
			delta := at.Sub(*s.Capture)
			if delta >= 0 && delta.Seconds() < float64(s.Duration)/float64(s.Timescale) {
				return (time.Duration(elapsed*float64(time.Second)) + delta).Milliseconds(), true
			}
		}
		elapsed += seconds(segments, i)
	}
	return 0, false
}
