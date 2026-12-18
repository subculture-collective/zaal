// Package polls runs timed channel polls. The database clock decides when voting ends.
package polls

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/points"
)

var (
	errActive = errors.New("a poll is already running")
	errClosed = errors.New("poll closed")
	errChoice = errors.New("choose an option in this poll")
	errFree   = errors.New("already voted")
	errExtra  = errors.New("extra votes need an enabled price and a free vote first")
)

type start struct {
	Question string   `json:"question"`
	Choices  []string `json:"choices"`
	Seconds  int      `json:"seconds"`
	Cost     int32    `json:"cost"`
}

func (s *start) valid() bool {
	clean := func(text string, limit int) bool {
		return text != "" && utf8.RuneCountInString(text) <= limit && !strings.ContainsFunc(text, unicode.IsControl)
	}
	s.Question = strings.TrimSpace(s.Question)
	if !clean(s.Question, 120) || len(s.Choices) < 2 || len(s.Choices) > 5 || s.Seconds < 5 || s.Seconds > 3600 || s.Cost < 0 {
		return false
	}
	seen := map[string]bool{}
	for i, c := range s.Choices {
		c = strings.TrimSpace(c)
		key := strings.ToLower(c)
		if !clean(c, 60) || seen[key] {
			return false
		}
		seen[key] = true
		s.Choices[i] = c
	}
	return true
}

func create(ctx context.Context, db *pgxpool.Pool, owner string, s start) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		// Serialize starts, including two simultaneous first polls for a channel.
		if _, err := tx.Exec(ctx, "SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE", owner); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `INSERT INTO channel_polls(channel_id,question,choices,cost,ends_at)
 SELECT $1,$2,$3,$4,clock_timestamp()+$5::int*interval '1 second'
 WHERE NOT EXISTS (SELECT FROM channel_polls WHERE channel_id=$1 AND ends_at>clock_timestamp())`, owner, s.Question, s.Choices, s.Cost, s.Seconds)
		if err == nil && tag.RowsAffected() == 0 {
			return errActive
		}
		return err
	})
}

type vote struct {
	Poll    uuid.UUID `json:"poll"`
	Request uuid.UUID `json:"request"`
	Choice  *int      `json:"choice"`
	Extra   bool      `json:"extra"`
}

func cast(ctx context.Context, db *pgxpool.Pool, owner, user string, v vote) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var price, count int
		var voted bool
		err := tx.QueryRow(ctx, `SELECT cost,cardinality(choices),EXISTS (
 SELECT FROM poll_votes WHERE poll_id=p.id AND user_id=$3 AND NOT extra)
 FROM channel_polls p WHERE id=$1 AND channel_id=$2 AND ends_at>clock_timestamp()`, v.Poll, owner, user).Scan(&price, &count, &voted)
		if errors.Is(err, pgx.ErrNoRows) {
			return errClosed
		}
		if err != nil {
			return err
		}
		if v.Choice == nil || *v.Choice < 0 || *v.Choice >= count {
			return errChoice
		}
		if v.Extra && (price == 0 || !voted) {
			return errExtra
		}
		tag, err := tx.Exec(ctx, `INSERT INTO poll_votes(poll_id,user_id,request_id,choice,extra)
 VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, v.Poll, user, v.Request, *v.Choice, v.Extra)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			var same bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM poll_votes WHERE poll_id=$1 AND user_id=$2 AND request_id=$3 AND choice=$4 AND extra=$5)`, v.Poll, user, v.Request, *v.Choice, v.Extra).Scan(&same); err != nil {
				return err
			}
			if !same {
				return errFree
			}
			return nil
		}
		if v.Extra {
			key := "poll:" + v.Poll.String() + ":" + v.Request.String()
			if err := points.Apply(ctx, tx, owner, user, key, "poll", -int64(price)); err != nil {
				return err
			}
		}
		// A concurrent spend can hold the ledger lock past the deadline.
		var open bool
		if err := tx.QueryRow(ctx, "SELECT ends_at>clock_timestamp() FROM channel_polls WHERE id=$1", v.Poll).Scan(&open); err != nil {
			return err
		}
		if !open {
			return errClosed
		}
		return nil
	})
}

type result struct {
	ID       string    `json:"id"`
	Question string    `json:"question"`
	Choices  []string  `json:"choices"`
	Cost     int       `json:"cost"`
	Ends     time.Time `json:"ends_at"`
	Votes    []int     `json:"votes"`
	Voted    bool      `json:"voted"`
}

func latest(ctx context.Context, db *pgxpool.Pool, owner, user string) (*result, error) {
	var p result
	err := db.QueryRow(ctx, `SELECT id,question,choices,cost,ends_at,
 ARRAY(SELECT (SELECT count(*)::int FROM poll_votes WHERE poll_id=p.id AND choice=i)
 FROM generate_series(0,cardinality(choices)-1) i ORDER BY i),
 EXISTS(SELECT FROM poll_votes WHERE poll_id=p.id AND user_id=nullif($2,'')::uuid AND NOT extra)
 FROM channel_polls p WHERE channel_id=$1 ORDER BY ends_at DESC LIMIT 1`, owner, user).Scan(&p.ID, &p.Question, &p.Choices, &p.Cost, &p.Ends, &p.Votes, &p.Voted)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &p, err
}
