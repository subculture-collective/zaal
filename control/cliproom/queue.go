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
	fields := strings.Fields(c.Text)
	if len(fields) != 2 {
		return invalid.Error(), nil
	}
	url, kind, err := link(public, fields[1])
	if err != nil {
		return err.Error(), nil
	}
	// Serialize capacity checks and duplicate votes for this room.
	var owner string
	err = tx.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", c.Channel).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return "no clip room for this channel.", nil
	}
	if err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('cliproom:' || $1, 0))", owner); err != nil {
		return "", err
	}
	tag, err := tx.Exec(ctx, `INSERT INTO cliproom_last_submission VALUES($1,$2,$3)
 ON CONFLICT(channel_id,viewer_id) DO UPDATE SET submitted_at=excluded.submitted_at
 WHERE cliproom_last_submission.submitted_at <= excluded.submitted_at - interval '30 seconds'`, owner, c.UserID, time.UnixMilli(c.ReceivedAtMS))
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() == 0 {
		return "wait 30 seconds between submissions.", nil
	}
	var id int64
	err = tx.QueryRow(ctx, "SELECT id FROM cliproom_items WHERE channel_id=$1 AND url=$2", owner, url).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		tag, err = tx.Exec(ctx, `INSERT INTO cliproom_items(channel_id,url,kind,submitter)
 SELECT $1,$2,$3,$4 WHERE (SELECT count(*) FROM cliproom_items WHERE channel_id=$1)<200`, owner, url, kind, c.UserID)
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
