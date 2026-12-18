package giveaway

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

// Round zero is the automatic draw. A reroll names the last round the
// streamer saw, so a double click cannot discard another set of winners.
func draw(ctx context.Context, db *pgxpool.Pool, owner, id string, previous int) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var count int
		err := tx.QueryRow(ctx, `UPDATE giveaways SET rounds=rounds+1
 WHERE id=$1 AND channel_id=$2 AND rounds=$3 AND ends_at<=clock_timestamp()
 AND (rounds=0 OR ends_at>clock_timestamp()-interval '30 days') RETURNING winners`, id, owner, previous).Scan(&count)
		if errors.Is(err, pgx.ErrNoRows) {
			return refusal("This draw is no longer available.")
		}
		if err != nil {
			return err
		}
		seed := make([]byte, 32)
		if _, err = rand.Read(seed); err != nil {
			return err
		}
		round := previous + 1
		if _, err = tx.Exec(ctx, "INSERT INTO giveaway_draws(giveaway_id,round,seed) VALUES($1,$2,$3)", id, round, seed); err != nil {
			return err
		}
		// Rank the remaining entrants by a seeded hash. UUID breaks even a hash tie.
		tag, err := tx.Exec(ctx, `INSERT INTO giveaway_winners(giveaway_id,round,place,user_id)
 SELECT $1,$2,row_number() OVER ranked,e.user_id FROM giveaway_entries e
 WHERE e.giveaway_id=$1 AND NOT EXISTS (SELECT FROM giveaway_winners w WHERE w.giveaway_id=$1 AND w.user_id=e.user_id)
 WINDOW ranked AS (ORDER BY sha256($3::bytea || uuid_send(e.user_id)),e.user_id)
 ORDER BY 3 LIMIT $4`, id, round, seed, count)
		if err == nil && previous > 0 && tag.RowsAffected() == 0 {
			return refusal("No new winners remain.")
		}
		return err
	})
}

func Prune(ctx context.Context, db *pgxpool.Pool) error {
	_, err := db.Exec(ctx, `DELETE FROM giveaway_entries e USING giveaways g
 WHERE g.id=e.giveaway_id AND g.ends_at<=clock_timestamp()-interval '30 days'`)
	return err
}

// Work from durable deadlines and pending announcements after a restart.
// Keep delivery outside the draw transaction. Chat deduplicates stable IDs.
func Run(ctx context.Context, db *pgxpool.Pool, nc *nats.Conn) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := due(ctx, db); err != nil {
				log.Printf("giveaway draw: %v", err)
			}
			if nc != nil {
				if err := announce(ctx, db, func(op context.Context, msg intake.BotReply) error { return intake.Announce(op, nc, msg) }); err != nil {
					log.Printf("giveaway announcement: %v", err)
				}
			}
		}
	}
}

func due(ctx context.Context, db *pgxpool.Pool) error {
	rows, err := db.Query(ctx, `SELECT channel_id,id FROM giveaways WHERE rounds=0 AND ends_at<=now() ORDER BY ends_at LIMIT 100`)
	if err != nil {
		return err
	}
	list, err := pgx.CollectRows(rows, pgx.RowToStructByPos[struct{ Owner, ID string }])
	if err != nil {
		return err
	}
	for _, p := range list {
		if err := draw(ctx, db, p.Owner, p.ID, 0); err != nil && reason(err) == "" {
			return err
		}
	}
	return nil
}

func announce(ctx context.Context, db *pgxpool.Pool, send func(context.Context, intake.BotReply) error) error {
	var channel, id, prize string
	var round, place int
	var names []string
	err := db.QueryRow(ctx, `SELECT lower(u.name),g.id,g.prize,d.round,d.next_place,
 ARRAY(SELECT v.name FROM giveaway_winners w JOIN users v ON v.id=w.user_id
 WHERE w.giveaway_id=g.id AND w.round=d.round AND w.place>=d.next_place AND w.place<d.next_place+10 ORDER BY w.place)
 FROM giveaway_draws d JOIN giveaways g ON g.id=d.giveaway_id JOIN users u ON u.id=g.channel_id
 WHERE d.next_place>0 AND d.retry_at<=now() ORDER BY d.retry_at,d.drawn_at LIMIT 1`).Scan(&channel, &id, &prize, &round, &place, &names)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	// At most ten 25-character names plus the 160-character prize per post.
	if len(names) > 0 {
		msg := intake.BotReply{Channel: channel, ID: fmt.Sprintf("%s-%d-%d", id, round, place), RetryRateLimit: true,
			Text: fmt.Sprintf("Giveaway %s · draw %d · winners @%s", prize, round, strings.Join(names, ", @"))}
		op, cancel := context.WithTimeout(ctx, 4*time.Second)
		defer cancel()
		err = send(op, msg)
	}
	// A rate-limited room must not block other channels. Advance only once,
	// even if two workers tried the same batch during a restart.
	_, updateErr := db.Exec(ctx, `UPDATE giveaway_draws SET
 next_place=CASE WHEN $4 THEN next_place
 WHEN EXISTS(SELECT FROM giveaway_winners WHERE giveaway_id=$1 AND round=$2 AND place>=next_place+10)
 THEN next_place+10 ELSE 0 END,
 retry_at=now()+CASE WHEN $4 THEN interval '5 seconds' ELSE interval '0 seconds' END
 WHERE giveaway_id=$1 AND round=$2 AND next_place=$3`, id, round, place, err != nil)
	return errors.Join(err, updateErr)
}
