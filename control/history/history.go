// Package history records each live broadcast and what happened in each minute
// of it, so that a streamer's figures outlive the players' QoE events. It keeps
// counts only. See control/README.md.
package history

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/database"
	"github.com/pressly/goose/v3/lock"
	"github.com/subculture-collective/zaal/control/directory"
)

const (
	// every is how often the live channels are sampled.
	every = 10 * time.Second
	// grace is how long a broadcast may go unseen and still be the same one, so
	// that a brief dropout does not split it in two.
	grace = 2 * time.Minute
	// A minute is counted once it and grace have passed, when it is known
	// whether the broadcast ended in it.
	countAfter = time.Minute + grace
	// giveUp is how long a minute waits for the chat before it is counted
	// without it.
	giveUp = time.Hour
	// countBatch is the most minutes one sample counts.
	countBatch = 100
	// How long the bucket and the chat have to answer.
	askTimeout = 3 * time.Second
)

//go:embed migrations/*.sql
var migrations embed.FS

// Migrate brings the history tables up to date. They have their own version
// table. Counting reads the follows (control/follow) and clips (control/vod)
// tables.
func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return err
	}
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return err
	}
	store, err := database.NewStore(database.DialectPostgres, "history_db_version")
	if err != nil {
		return err
	}
	db := stdlib.OpenDBFromPool(pool)
	defer func() { _ = db.Close() }()
	provider, err := goose.NewProvider("", db, files, goose.WithStore(store), goose.WithSessionLocker(locker))
	if err != nil {
		return err
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("migrate history: %w", err)
	}
	return nil
}

// Recorder keeps the history of every channel.
type Recorder struct {
	db *pgxpool.Pool
	// live returns the live channels; see directory.Directory.Live.
	live func(context.Context) ([]directory.Channel, error)
	// Recording names the recording a broadcast is making now, or ""; see
	// vod.Handler.LiveRecording. Nil records none.
	Recording func(context.Context, string) (string, error)
	// Messages counts a broadcast's chat messages in [from, to). Nil without chat.
	Messages func(ctx context.Context, broadcast string, from, to time.Time) (int, error)
	// Arrivals takes the viewers counted by where they came from since it was
	// last asked; see directory.Directory.TakeArrivals.
	Arrivals func() map[directory.Arrival]int
	now      func() time.Time
}

// New keeps the history in db.
func New(db *pgxpool.Pool, live func(context.Context) ([]directory.Channel, error)) *Recorder {
	return &Recorder{db: db, live: live, now: time.Now}
}

// Run samples the live channels until ctx is done. What it knows is in the
// database, so a restart carries on with the broadcasts that are still live.
func (r *Recorder) Run(ctx context.Context) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	failing := false
	for {
		err := r.sample(ctx)
		// Once per outage, not every sample.
		if err != nil && !failing {
			log.Printf("history: %v", err)
		} else if err == nil && failing {
			log.Print("history: recording again")
		}
		failing = err != nil
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// sample notes who is live and counts the minutes that are due.
func (r *Recorder) sample(ctx context.Context) error {
	now := r.now().UTC()
	// Taken before looking at what is live: every one of them arrived at a
	// broadcast that was live by then, so its row exists after observe.
	var arrivals map[directory.Arrival]int
	if r.Arrivals != nil {
		arrivals = r.Arrivals()
	}
	return errors.Join(r.observe(ctx, now), r.arrive(ctx, arrivals), r.count(ctx, now))
}

// arrive adds the viewers to their broadcasts' counts by source. Those of a
// broadcast without a row are dropped.
func (r *Recorder) arrive(ctx context.Context, arrivals map[directory.Arrival]int) error {
	for a, viewers := range arrivals {
		if _, err := r.db.Exec(ctx, `INSERT INTO broadcast_sources AS b (session_id, minute, source, domain, viewers)
			SELECT id, $2, $3, $4, $5 FROM broadcast_sessions WHERE broadcast = $1 AND ended_at IS NULL
			ON CONFLICT (session_id, minute, source, domain) DO UPDATE SET viewers = b.viewers + excluded.viewers`,
			a.Broadcast, a.Minute, a.Source, a.Domain, viewers); err != nil {
			return err
		}
	}
	return nil
}

func (r *Recorder) observe(ctx context.Context, now time.Time) error {
	channels, err := r.live(ctx)
	if err != nil {
		// Not knowing what is live ends nothing.
		return err
	}
	// Not nil, which would be NULL to Postgres and match nothing below.
	names := []string{}
	var failed []error
	for _, c := range channels {
		names = append(names, c.Broadcast)
		if err := r.channel(ctx, c, now); err != nil {
			failed = append(failed, fmt.Errorf("%s: %w", c.Broadcast, err))
		}
	}
	_, err = r.db.Exec(ctx, `UPDATE broadcast_sessions SET ended_at = seen_at
		WHERE ended_at IS NULL AND seen_at < $1 AND NOT broadcast = ANY($2)`, now.Add(-grace), names)
	return errors.Join(append(failed, err)...)
}

// channel adds one sample of a live channel to its broadcast, starting a new
// one when the channel's last one is over.
func (r *Recorder) channel(ctx context.Context, c directory.Channel, now time.Time) error {
	minute := now.Truncate(time.Minute)
	var id int64
	var seen time.Time
	var recording string
	var newMinute bool
	err := r.db.QueryRow(ctx, `SELECT id, seen_at, coalesce(recording, ''),
		NOT EXISTS (SELECT 1 FROM broadcast_minutes WHERE session_id = s.id AND minute = $2)
		FROM broadcast_sessions s WHERE broadcast = $1 AND ended_at IS NULL`,
		c.Broadcast, minute).Scan(&id, &seen, &recording, &newMinute)
	open := err == nil
	if !open && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	// Once a minute is often enough to notice a new recording.
	found := ""
	if r.Recording != nil && (!open || recording == "" || newMinute) {
		ask, cancel := context.WithTimeout(ctx, askTimeout)
		defer cancel()
		if found, err = r.Recording(ask, c.Broadcast); err != nil {
			// The viewers are still worth keeping.
			log.Printf("history: %s: recording: %v", c.Broadcast, err)
		}
	}
	started := c.StartedAt
	if open {
		var ended *time.Time
		switch {
		case found != "" && recording != "" && found != recording:
			// The recorder names a recording for each time a stream is
			// published, so this is a new broadcast.
			ended, started = &now, now
		case now.Sub(seen) > grace && (found == "" || found != recording):
			// A recording still being made is the same broadcast however long
			// this process was away.
			ended = &seen
			if started.Before(seen) {
				started = now
			}
		}
		if ended != nil {
			if _, err := r.db.Exec(ctx, "UPDATE broadcast_sessions SET ended_at = $2 WHERE id = $1", id, *ended); err != nil {
				return err
			}
			open = false
		}
	}
	if !open {
		if err := r.db.QueryRow(ctx, `INSERT INTO broadcast_sessions (broadcast, started_at, seen_at, title, category)
			VALUES ($1, $2, $3, $4, $5) RETURNING id`, c.Broadcast, started, now, c.Title, c.Category).Scan(&id); err != nil {
			return err
		}
	}
	_, err = r.db.Exec(ctx, `WITH seen AS (
			UPDATE broadcast_sessions SET seen_at = $2, recording = coalesce(recording, nullif($3, '')) WHERE id = $1)
		INSERT INTO broadcast_minutes AS m (session_id, minute, viewers) VALUES ($1, $4, $5)
		ON CONFLICT (session_id, minute) DO UPDATE SET viewers = greatest(m.viewers, excluded.viewers)`,
		id, now, found, minute, c.Viewers)
	return err
}

type due struct {
	Session   int64
	Minute    time.Time
	Broadcast string
	// The part of the minute that the broadcast covers.
	From, To time.Time
}

// count fills in the follows, clips and chat messages of the minutes that are over.
func (r *Recorder) count(ctx context.Context, now time.Time) error {
	rows, err := r.db.Query(ctx, `SELECT m.session_id, m.minute, s.broadcast,
		greatest(m.minute, s.started_at), least(m.minute + interval '1 minute', s.ended_at)
		FROM broadcast_minutes m JOIN broadcast_sessions s ON s.id = m.session_id
		WHERE m.follows IS NULL AND m.minute <= $1 ORDER BY m.minute LIMIT $2`, now.Add(-countAfter), countBatch)
	if err != nil {
		return err
	}
	minutes, err := pgx.CollectRows(rows, pgx.RowToStructByPos[due])
	if err != nil {
		return err
	}
	for _, m := range minutes {
		var messages *int
		var silent error
		if r.Messages != nil {
			ask, cancel := context.WithTimeout(ctx, askTimeout)
			n, err := r.Messages(ask, m.Broadcast, m.From, m.To)
			cancel()
			if err == nil {
				messages = &n
			} else if silent = fmt.Errorf("%s: chat messages: %w", m.Broadcast, err); now.Sub(m.Minute) < giveUp {
				// The chat is not answering: leave the minute for a later sample.
				return silent
			}
		}
		if _, err := r.db.Exec(ctx, `UPDATE broadcast_minutes SET chat_messages = $3,
			follows = (SELECT count(*) FROM follows f JOIN users u ON u.id = f.channel_id
				WHERE lower(u.name) || '.hang' = $4 AND f.created_at >= $5 AND f.created_at < $6),
			clips = (SELECT count(*) FROM clips WHERE broadcast = $4 AND created_at >= $5 AND created_at < $6)
			WHERE session_id = $1 AND minute = $2`,
			m.Session, m.Minute, messages, m.Broadcast, m.From, m.To); err != nil {
			return err
		}
		// One unanswered ask a sample, so a backlog never holds up sampling.
		if silent != nil {
			return silent
		}
	}
	return nil
}
