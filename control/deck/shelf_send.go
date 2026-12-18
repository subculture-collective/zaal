package deck

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
)

// Only approve the links the producer saw. Another curator can append to
// the shelf while the desk is open, or remove one and invalidate this batch.
func (h *Handler) sendShelf(ctx context.Context, tx pgx.Tx, owner, channel string, u *auth.User, shelfID string, ids []string) error {
	rows, err := tx.Query(ctx, `SELECT id,segment,normalized_url,url FROM deck_shelf_items
 WHERE shelf_id=$1 AND id::text=ANY($2) ORDER BY position`, shelfID, ids)
	if err != nil {
		return err
	}
	links, err := pgx.CollectRows(rows, pgx.RowToStructByPos[approvalLink])
	if err != nil {
		return err
	}
	if len(links) != len(ids) {
		return pgx.ErrNoRows
	}

	return h.approveLinks(ctx, tx, owner, channel, u, links)
}

type approvalLink struct{ ID, Segment, Key, URL string }

// Caller holds the channel lock. Links without a shelf item ID come directly
// from quick add and still need extraction.
func (h *Handler) approveLinks(ctx context.Context, tx pgx.Tx, owner, channel string, u *auth.User, links []approvalLink) error {
	if h.Audit == nil {
		return errors.New("audit unavailable")
	}
	// Chat intake takes this lock when matching active URLs.
	var duplicates bool
	err := tx.QueryRow(ctx, "SELECT allow_duplicates FROM deck_settings WHERE channel_id=$1 FOR UPDATE", owner).Scan(&duplicates)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	for _, link := range links {
		if !duplicates {
			var exists bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM deck_items WHERE channel_id=$1 AND normalized_url=$2 AND status IN ('pending','approved'))`, owner, link.Key).Scan(&exists); err != nil {
				return err
			}
			if exists {
				return errActiveLink
			}
		}
		segment, err := deckSegment(ctx, tx, owner, link.Segment)
		if err != nil {
			return err
		}
		var id string
		if link.ID == "" {
			err = tx.QueryRow(ctx, `INSERT INTO deck_items(channel_id,status,approver_id,approved_at,position,url,normalized_url,kind)
 SELECT $1,'approved',$2,now(),coalesce(max(position)+1,0),$3,$4,'link'
 FROM deck_items WHERE channel_id=$1 AND status='approved' RETURNING id`, owner, u.ID, link.URL, link.Key).Scan(&id)
		} else {
			err = tx.QueryRow(ctx, `INSERT INTO deck_items(channel_id,status,approver_id,approved_at,position,segment_id,moderator_notes,
 url,normalized_url,kind,title,description,extracted_text,publisher,author,thumbnail,published_at,duration_seconds)
 SELECT $1,'approved',$2,now(),(SELECT coalesce(max(position)+1,0) FROM deck_items WHERE channel_id=$1 AND status='approved'),$3,notes,
 url,normalized_url,kind,title,description,extracted_text,publisher,author,thumbnail,published_at,duration_seconds
 FROM deck_shelf_items WHERE id=$4 RETURNING id`, owner, u.ID, segment, link.ID).Scan(&id)
		}
		if err != nil {
			return err
		}
		if err := queueAI(ctx, tx, id); err != nil {
			return err
		}
	}
	auditCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	return h.Audit(auditCtx, chat.Action{Event: chat.Event{Type: "deck_approve", Channel: "chat:" + auth.Broadcast(channel), AtMS: time.Now().UnixMilli()}, ModeratorID: u.ID, Moderator: u.Name})
}
