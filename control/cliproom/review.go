package cliproom

import (
	"context"
	"errors"
	"slices"

	"github.com/jackc/pgx/v5"
)

type item struct {
	ID        int64  `json:"id"`
	URL       string `json:"url"`
	Kind      string `json:"kind"`
	Submitter string `json:"submitter"`
	Votes     int    `json:"votes"`
	Approved  bool   `json:"approved"`
	Playing   bool   `json:"playing"`
	Position  int64  `json:"-"`
	card
}

type change struct {
	ID     int64  `json:"id"`
	Action string `json:"action"`
}

var (
	invalidAction = errors.New("invalid clip room action")
	stale         = errors.New("item missing or no longer eligible for that action")
)

func list(ctx context.Context, tx pgx.Tx, owner string) ([]item, error) {
	rows, err := tx.Query(ctx, `SELECT i.id, i.url, i.kind, u.name,
 (SELECT count(*) FROM cliproom_votes WHERE item_id=i.id),
 i.approved, i.playing, coalesce(i.position,i.id)
 FROM cliproom_items i JOIN users u ON u.id=i.submitter
 WHERE i.channel_id=$1 ORDER BY i.approved, coalesce(i.position,i.id)`, owner)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (item, error) {
		var i item
		err := row.Scan(&i.ID, &i.URL, &i.Kind, &i.Submitter, &i.Votes, &i.Approved, &i.Playing, &i.Position)
		return i, err
	})
}

// Serialize edits with submissions. Never accept a channel, playback URL or
// absolute position from the desk. Moving swaps two adjacent approved slots.
func review(ctx context.Context, tx pgx.Tx, owner string, c change) error {
	if err := lockRoom(ctx, tx, owner); err != nil {
		return err
	}
	var query string
	switch c.Action {
	case "approve":
		query = "UPDATE cliproom_items SET approved=true WHERE channel_id=$1 AND id=$2 AND NOT approved"
	case "reject":
		query = "DELETE FROM cliproom_items WHERE channel_id=$1 AND id=$2 AND NOT approved"
	case "skip":
		query = "DELETE FROM cliproom_items WHERE channel_id=$1 AND id=$2 AND approved"
	case "play":
		// If the target isn't approved in this room the transaction rolls back,
		// including this update, leaving the current selection in place.
		if _, err := tx.Exec(ctx, "UPDATE cliproom_items SET playing=false WHERE channel_id=$1 AND playing", owner); err != nil {
			return err
		}
		query = "UPDATE cliproom_items SET playing=true WHERE channel_id=$1 AND id=$2 AND approved"
	case "up", "down":
		items, err := list(ctx, tx, owner)
		if err != nil {
			return err
		}
		index := slices.IndexFunc(items, func(i item) bool { return i.ID == c.ID && i.Approved })
		if index < 0 {
			return stale
		}
		i := items[index]
		next := index + 1
		if c.Action == "up" {
			next = index - 1
		}
		if next < 0 || next >= len(items) || !items[next].Approved {
			return stale
		}
		other := items[next]
		tag, err := tx.Exec(ctx, `UPDATE cliproom_items SET position=CASE WHEN id=$2 THEN $4::bigint ELSE $5::bigint END
 WHERE channel_id=$1 AND id IN ($2,$3)`, owner, i.ID, other.ID, other.Position, i.Position)
		if err == nil && tag.RowsAffected() != 2 {
			return stale
		}
		return err
	default:
		return invalidAction
	}
	tag, err := tx.Exec(ctx, query, owner, c.ID)
	if err == nil && tag.RowsAffected() != 1 {
		return stale
	}
	return err
}
