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

type window struct {
	Open      bool       `json:"open"`
	EndsAt    *time.Time `json:"ends_at"`
	Automatic bool       `json:"automatic"`
}

// Serialize the desk and both chat commands with queue capacity and votes.
func lockRoom(ctx context.Context, tx pgx.Tx, owner string) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('cliproom:' || $1, 0))", owner)
	return err
}

func channelOwner(ctx context.Context, tx pgx.Tx, channel string) (string, error) {
	var owner string
	err := tx.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", channel).Scan(&owner)
	return owner, err
}

// Compare against the deadline on every read. A restart or a late cleanup job
// cannot extend the window. Ignore messages sent before the room opened.
func current(ctx context.Context, tx pgx.Tx, owner string, received *time.Time) (window, error) {
	var w window
	err := tx.QueryRow(ctx, `SELECT opened_at IS NOT NULL AND ($2::timestamptz IS NULL OR opened_at <= $2)
 AND (ends_at IS NULL OR ends_at > clock_timestamp()), ends_at, automatic
 FROM cliproom_windows WHERE channel_id=$1`, owner, received).Scan(&w.Open, &w.EndsAt, &w.Automatic)
	if errors.Is(err, pgx.ErrNoRows) {
		return window{}, nil
	}
	if !w.Open {
		w.EndsAt = nil
	}
	return w, err
}

func setWindow(ctx context.Context, tx pgx.Tx, owner string, opened, ends *time.Time, automatic *bool) error {
	if err := lockRoom(ctx, tx, owner); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `INSERT INTO cliproom_windows(channel_id,opened_at,ends_at,automatic)
 VALUES ($1,$2,$3,coalesce($4,false))
 ON CONFLICT(channel_id) DO UPDATE SET opened_at=excluded.opened_at, ends_at=excluded.ends_at,
 automatic=coalesce($4,cliproom_windows.automatic)`, owner, opened, ends, automatic)
	return err
}

func RoomCommand(nc *nats.Conn) func(context.Context, pgx.Tx, intake.Command) error {
	return func(ctx context.Context, tx pgx.Tx, c intake.Command) error {
		answer, err := controlRoom(ctx, tx, c)
		if err != nil || answer == "" {
			return err
		}
		return intake.Reply(ctx, nc, c, answer)
	}
}

func controlRoom(ctx context.Context, tx pgx.Tx, c intake.Command) (string, error) {
	owner, err := channelOwner(ctx, tx, c.Channel)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && owner != c.UserID {
		return "only the channel owner can change the clip room.", nil
	}
	if err != nil {
		return "", err
	}
	const usage = "use !room open [30m] [manual|auto] or !room close."
	fields := strings.Fields(strings.ToLower(c.Text))
	if len(fields) == 2 && fields[1] == "close" {
		return "clip room closed.", setWindow(ctx, tx, owner, nil, nil, nil)
	}
	if len(fields) < 2 || fields[1] != "open" {
		return usage, nil
	}
	args := fields[2:]
	var automatic *bool
	if n := len(args); n > 0 && (args[n-1] == "auto" || args[n-1] == "manual") {
		auto := args[n-1] == "auto"
		automatic = &auto
		args = args[:n-1]
	}
	opened := time.UnixMilli(c.ReceivedAtMS)
	var ends *time.Time
	if len(args) > 0 {
		duration, err := time.ParseDuration(args[0])
		if len(args) != 1 || err != nil || duration <= 0 {
			return usage, nil
		}
		end := opened.Add(duration)
		if !end.After(time.Now()) {
			return "that clip room window already ended.", nil
		}
		ends = &end
	}
	return "clip room open.", setWindow(ctx, tx, owner, &opened, ends, automatic)
}
