// Package evasion builds an ephemeral, review-only queue for site admins.
package evasion

import (
	"context"
	"crypto/sha256"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/chat"
)

// Count all retained accounts before applying any eligibility filters.
// Keep tags inside Postgres. A restart (including rotation) requires fresh
// observations on both sides, even when two old tags still match each other.
const pairs = `
 WITH observed AS (
    SELECT user_id, observed_at, address_tag, count(*) OVER (PARTITION BY address_tag) AS accounts
    FROM address_observations WHERE observed_at > now() - interval '24 hours'
 )
 SELECT a.id, a.name, x.observed_at, b.id, b.name, b.created_at, y.observed_at
 FROM observed x JOIN observed y ON y.address_tag=x.address_tag AND y.user_id<>x.user_id
 JOIN users a ON a.id=x.user_id JOIN users b ON b.id=y.user_id
 WHERE x.accounts=2 AND y.accounts=2
   AND x.observed_at > $1 AND x.observed_at > now() - interval '30 minutes'
   AND x.observed_at < b.created_at AND b.created_at < y.observed_at AND y.observed_at <= now()
   AND length(a.name) >= 8 AND lower(left(b.name,length(a.name)))=lower(a.name)
   AND substr(b.name,length(a.name)+1) ~ '^[0-9]{1,4}$'
 ORDER BY y.observed_at DESC, b.id`

type pair struct {
	originalID, original   string
	first                  time.Time
	candidateID, candidate string
	created, last          time.Time
}

type review struct {
	ID                      string    `json:"id"`
	Channel                 string    `json:"channel"`
	Original                string    `json:"original"`
	Candidate               string    `json:"candidate"`
	Banned                  time.Time `json:"banned_at"`
	Created                 time.Time `json:"created_at"`
	Posted                  time.Time `json:"posted_at"`
	Expires                 time.Time `json:"expires_at"`
	revision                uint64
	originalID, candidateID string
}

type queue struct {
	db    *pgxpool.Pool
	since time.Time
	js    jetstream.JetStream
}

func (q queue) open(ctx context.Context) ([]review, error) {
	rows, err := q.db.Query(ctx, pairs, q.since)
	if err != nil {
		return nil, err
	}
	matches, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (pair, error) {
		var p pair
		err := row.Scan(&p.originalID, &p.original, &p.first, &p.candidateID, &p.candidate, &p.created, &p.last)
		return p, err
	})
	if err != nil {
		return nil, err
	}
	out := []review{}
	for _, p := range matches {
		// A later message must never inherit a cached observation. Wait for
		// a subsequent verified token request. Even then the two HTTP requests
		// say nothing about which connection carried the message.
		after := p.last.Add(-5 * time.Minute)
		if p.created.After(after) {
			after = p.created
		}
		activity, err := chat.ActivityDuringBan(ctx, q.js, p.originalID, p.candidateID, p.candidate, after, p.last)
		if err != nil {
			return nil, err
		}
		for _, a := range activity {
			if !a.BannedAt.After(p.first) || !p.created.After(a.BannedAt) || p.created.Sub(a.BannedAt) > 10*time.Minute {
				continue
			}
			var closed bool
			err := q.db.QueryRow(ctx, `SELECT EXISTS(SELECT FROM evasion_decisions
    WHERE channel=$1 AND ban_revision=$2 AND banned_id=$3 AND candidate_id=$4)`,
				a.Channel, a.Revision, p.originalID, p.candidateID).Scan(&closed)
			if err != nil {
				return nil, err
			}
			expires := p.first.Add(30 * time.Minute)
			if closed || !time.Now().Before(expires) {
				continue
			}
			// Bind the form to this evidence snapshot. Subsequent messages or
			// renewals cannot reopen an already decided pair and ban revision.
			id := fmt.Sprintf("%x", sha256.Sum256(fmt.Appendf(nil, "%s/%d/%s/%s/%s/%s/%d/%d/%d",
				a.Channel, a.Revision, p.originalID, p.candidateID, p.original, p.candidate,
				p.first.UnixMicro(), p.last.UnixMicro(), a.PostedAt.UnixMilli())))
			out = append(out, review{ID: id, Channel: a.Channel, Original: p.original, Candidate: p.candidate,
				Banned: a.BannedAt, Created: p.created, Posted: a.PostedAt, Expires: expires,
				revision: a.Revision, originalID: p.originalID, candidateID: p.candidateID})
		}
	}
	return out, nil
}

// Prune runs even with detection disabled.
func Prune(ctx context.Context, db *pgxpool.Pool) error {
	_, err := db.Exec(ctx, "DELETE FROM evasion_decisions WHERE decided_at <= now() - interval '24 hours'")
	return err
}
