package cliproom

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func Command(nc *nats.Conn, public string) func(context.Context, pgx.Tx, intake.Command) error {
	return func(ctx context.Context, tx pgx.Tx, c intake.Command) error {
		answer, err := submit(ctx, tx, public, c)
		if err != nil || answer == "" {
			return err
		}
		return intake.Reply(ctx, nc, c, answer)
	}
}

func submit(ctx context.Context, tx pgx.Tx, public string, c intake.Command) (string, error) {
	owner, err := channelOwner(ctx, tx, c.Channel)
	if errors.Is(err, pgx.ErrNoRows) {
		return "no clip room for this channel.", nil
	}
	if err != nil {
		return "", err
	}
	if err = lockRoom(ctx, tx, owner); err != nil {
		return "", err
	}
	received := time.UnixMilli(c.ReceivedAtMS)
	w, err := current(ctx, tx, owner, &received)
	if err != nil {
		return "", err
	}
	if !w.Open {
		return "the clip room is closed.", nil
	}
	fields := strings.Fields(c.Text)
	if len(fields) != 2 {
		return invalid.Error(), nil
	}
	url, kind, err := link(public, fields[1])
	if err != nil {
		return err.Error(), nil
	}
	tag, err := tx.Exec(ctx, `INSERT INTO cliproom_last_submission(channel_id,viewer_id,submitted_at) VALUES($1,$2,$3)
 ON CONFLICT(channel_id,viewer_id) DO UPDATE SET submitted_at=excluded.submitted_at
 WHERE cliproom_last_submission.submitted_at <= excluded.submitted_at - interval '30 seconds'
 AND cliproom_last_submission.cleared_through < excluded.submitted_at`, owner, c.UserID, received)
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() == 0 {
		// Silently discard retries of commands cleared by moderation.
		var cleared bool
		err := tx.QueryRow(ctx, `SELECT cleared_through >= $3 FROM cliproom_last_submission
 WHERE channel_id=$1 AND viewer_id=$2`, owner, c.UserID, received).Scan(&cleared)
		if err != nil || cleared {
			return "", err
		}
		return "wait 30 seconds between submissions.", nil
	}
	var id int64
	// Older rooms stored the public URL with the clip ID in the query.
	// Both addresses must vote for the same item, even in a full room.
	legacy := url
	if kind == "clip" {
		legacy = strings.Replace(url, "/clips/", "/clip.html?id=", 1)
	}
	err = tx.QueryRow(ctx, "SELECT id FROM cliproom_items WHERE channel_id=$1 AND url IN ($2,$3)", owner, url, legacy).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		tag, err = tx.Exec(ctx, `INSERT INTO cliproom_items(channel_id,url,kind,submitter,approved,submitted_at)
 SELECT $1,$2,$3,$4,$5,$6 WHERE (SELECT count(*) FROM cliproom_items WHERE channel_id=$1)<200`, owner, url, kind, c.UserID, w.Automatic, received)
		if err != nil {
			return "", err
		}
		if tag.RowsAffected() == 0 {
			return "the clip queue is full.", nil
		}
		return "queued your link.", nil
	}
	if err != nil {
		return "", err
	}
	tag, err = tx.Exec(ctx, "INSERT INTO cliproom_votes VALUES ($1,$2) ON CONFLICT DO NOTHING", id, c.UserID)
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() == 0 {
		return "you already voted for this link.", nil
	}
	return "already queued. Added your vote.", nil
}
