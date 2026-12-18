// Package points records signed amounts in an append-only per-channel ledger.
package points

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var ErrInsufficient = errors.New("insufficient channel points")

// Balance includes grants and spends for just this viewer and channel.
func Balance(ctx context.Context, db *pgxpool.Pool, channel, user string) (int64, error) {
	var amount int64
	err := db.QueryRow(ctx, "SELECT coalesce(sum(amount),0)::bigint FROM point_ledger WHERE channel_id=$1 AND user_id=$2", channel, user).Scan(&amount)
	return amount, err
}

// Apply runs inside the transaction that grants or spends the points. A replay
// succeeds even if the original spend exhausted the balance.
func Apply(ctx context.Context, tx pgx.Tx, channel, user, key, reason string, amount int64) error {
	// Ordinary writes can run together. A reset takes this channel lock
	// exclusively before summing balances. firstChat takes it in SQL.
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock_shared(hashtextextended('points:' || $1::uuid::text,0))", channel); err != nil {
		return err
	}
	if amount < 0 {
		// Lock before reading the balance so concurrent spenders see the last commit.
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('points:' || $1::uuid::text || ':' || $2::uuid::text,0))", channel, user); err != nil {
			return err
		}
		var enough bool
		err := tx.QueryRow(ctx, `SELECT coalesce(bool_or(entry_key=$3),false) OR coalesce(sum(amount),0)+$4::bigint >= 0
 FROM point_ledger WHERE channel_id=$1 AND user_id=$2`, channel, user, key, amount).Scan(&enough)
		if err != nil {
			return err
		}
		if !enough {
			return ErrInsufficient
		}
	}
	_, err := tx.Exec(ctx, `INSERT INTO point_ledger(channel_id,user_id,entry_key,reason,amount)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, channel, user, key, reason, amount)
	return err
}

// Follow runs in the follow transaction. Even a zero bonus consumes the key.
func Follow(ctx context.Context, tx pgx.Tx, channel, user string) error {
	settings, err := readSettings(ctx, tx, channel)
	if err != nil {
		return err
	}
	return Apply(ctx, tx, channel, user, "follow", "follow", int64(settings.Follow))
}
