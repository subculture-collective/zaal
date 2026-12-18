package deck

import (
	"cmp"
	"context"
	"errors"
	"log"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/deck/extract"
)

// RunMetadata drains committed submissions one at a time. A restart leaves
// unfinished links eligible. No transaction stays open while fetching a URL.
func (h *Handler) RunMetadata(ctx context.Context, e *extract.Extractor) {
	idle := time.NewTimer(0)
	defer idle.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-idle.C:
		}
		found, err := h.readNext(ctx, e.Extract)
		if err != nil && ctx.Err() == nil {
			log.Printf("deck metadata: %v", err)
		}
		if found && err == nil {
			idle.Reset(0)
		} else {
			idle.Reset(time.Second)
		}
	}
}

func (h *Handler) readNext(ctx context.Context, read func(context.Context, string) (extract.Metadata, error)) (bool, error) {
	var id, raw, owner string
	err := h.db.QueryRow(ctx, `SELECT id,url,channel_id FROM deck_items
 WHERE kind='link' AND status IN ('pending','approved')
 ORDER BY submitted_at,id LIMIT 1`).Scan(&id, &raw, &owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}

	// Extract returns the kind and any available fields even on a miss.
	// Don't retry an unavailable provider forever or log private query strings.
	m, _ := read(ctx, raw)
	if ctx.Err() != nil {
		return false, ctx.Err()
	}
	// A remote page can contain NULs, which PostgreSQL text rejects.
	clean := func(s string) string {
		return strings.ReplaceAll(strings.ToValidUTF8(s, "�"), "\x00", "")
	}
	result, err := h.db.Exec(ctx, `UPDATE deck_items SET kind=$2,title=$3,description=$4,
 extracted_text=$5,publisher=$6,author=$7,thumbnail=$8,published_at=$9,duration_seconds=$10
 WHERE id=$1 AND kind='link' AND status IN ('pending','approved')`,
		id, cmp.Or(m.Kind, "unknown"), clean(m.Title), clean(m.Description), clean(m.Text),
		clean(m.Publisher), clean(m.Author), clean(m.Thumbnail), m.PublishedAt, m.DurationSeconds)
	if err == nil && result.RowsAffected() == 1 {
		h.Publish.DeckChanged(owner)
	}
	return true, err
}
