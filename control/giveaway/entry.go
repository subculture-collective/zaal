// Package giveaway runs timed, single-entry channel giveaways.
package giveaway

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/points"
)

type settings struct {
	Prize   string `json:"prize"`
	Keyword string `json:"keyword"`
	Seconds int32  `json:"seconds"`
	Winners int32  `json:"winners"`
	Days    int32  `json:"days"`
	Minutes int32  `json:"minutes"`
	Cost    int32  `json:"cost"`
}

var keyword = regexp.MustCompile(`^![a-z0-9-]{1,32}$`)

func (s *settings) valid() bool {
	s.Prize = strings.TrimSpace(s.Prize)
	s.Keyword = strings.ToLower(strings.TrimSpace(s.Keyword))
	if s.Keyword == "" {
		s.Keyword = "!enter"
	}
	return s.Prize != "" && utf8.RuneCountInString(s.Prize) <= 160 && !strings.ContainsFunc(s.Prize, unicode.IsControl) &&
		keyword.MatchString(s.Keyword) && s.Keyword != "!clip" && s.Keyword != "!points" && s.Keyword != "!submit" && s.Keyword != "!video" &&
		s.Seconds >= 15 && s.Seconds <= 3600 && s.Winners >= 1 && s.Winners <= 50 &&
		s.Days >= 0 && s.Days <= 36500 && s.Minutes >= 0 && s.Cost >= 0
}

type refusal string

func (r refusal) Error() string { return string(r) }

const closed refusal = "Giveaway closed."

// Hold a shared lock until commit. The draw waits for every accepted entry
// and its debit, but unrelated viewers can still enter in parallel.
func enter(ctx context.Context, tx pgx.Tx, owner, user, id string) error {
	var days, minutes, cost int
	var followed, watched bool
	err := tx.QueryRow(ctx, `SELECT days,minutes,cost,
 EXISTS(SELECT FROM follows WHERE follower_id=$3 AND channel_id=$2 AND created_at<=clock_timestamp()-days*interval '24 hours'),
 coalesce((SELECT elapsed_ms FROM giveaway_watch WHERE channel_id=$2 AND user_id=$3),0)
 +coalesce((SELECT watched_ms FROM point_watch WHERE channel_id=$2 AND user_id=$3),0)>=minutes::bigint*60000
 FROM giveaways WHERE id=$1 AND channel_id=$2 AND rounds=0 AND ends_at>clock_timestamp() FOR SHARE`, id, owner, user).Scan(&days, &minutes, &cost, &followed, &watched)
	if errors.Is(err, pgx.ErrNoRows) {
		return closed
	}
	if err != nil {
		return err
	}
	if days == 1 && !followed {
		return refusal("Follow this channel for at least one day first.")
	}
	if days > 0 && !followed {
		return refusal(fmt.Sprintf("Follow this channel for at least %d days first.", days))
	}
	if !watched {
		return refusal(fmt.Sprintf("Watch this channel live for at least %d min first.", minutes))
	}
	tag, err := tx.Exec(ctx, `INSERT INTO giveaway_entries VALUES($1,$2) ON CONFLICT DO NOTHING`, id, user)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return refusal("You already entered this giveaway.")
	}
	if cost > 0 {
		if err := points.Apply(ctx, tx, owner, user, "giveaway:"+id, "giveaway", -int64(cost)); err != nil {
			return err
		}
	}
	var open bool
	if err := tx.QueryRow(ctx, "SELECT ends_at>clock_timestamp() FROM giveaways WHERE id=$1", id).Scan(&open); err != nil {
		return err
	}
	if !open {
		return closed
	}
	return nil
}

func reason(err error) string {
	var denied refusal
	if errors.As(err, &denied) || errors.Is(err, points.ErrInsufficient) {
		return err.Error()
	}
	return ""
}

func Command(nc *nats.Conn) func(context.Context, pgx.Tx, intake.Command) error {
	return func(ctx context.Context, tx pgx.Tx, c intake.Command) error {
		if uuid.Validate(c.UserID) != nil {
			return nil
		}
		var owner, id string
		var cost int
		words := strings.Fields(strings.ToLower(c.Text))
		if len(words) == 0 {
			return nil
		}
		// A delayed hold or redelivery must never enter a later giveaway.
		err := tx.QueryRow(ctx, `SELECT g.channel_id,g.id,g.cost FROM giveaways g
 JOIN users u ON u.id=g.channel_id JOIN users viewer ON viewer.id=$4
 WHERE lower(u.name)=$1 AND g.keyword=$2 AND g.starts_at<=to_timestamp($3::double precision/1000)
 AND g.ends_at>to_timestamp($3::double precision/1000)`, c.Channel, words[0], c.ReceivedAtMS, c.UserID).Scan(&owner, &id, &cost)
		if errors.Is(err, pgx.ErrNoRows) {
			if words[0] == "!enter" {
				return intake.Reply(ctx, nc, c, "No giveaway is open for !enter.")
			}
			return nil
		}
		if err != nil {
			return err
		}
		// Require the price in a paid command so a reused keyword can't silently spend points.
		want := words[0]
		if cost > 0 {
			want += fmt.Sprintf(" %d", cost)
		}
		if strings.Join(words, " ") != want {
			return intake.Reply(ctx, nc, c, fmt.Sprintf("Use %s to enter for %d channel points.", want, cost))
		}
		// Roll back refused spends without rolling back the intake receipt.
		err = pgx.BeginFunc(ctx, tx, func(sub pgx.Tx) error { return enter(ctx, sub, owner, c.UserID, id) })
		if msg := reason(err); msg != "" {
			return intake.Reply(ctx, nc, c, msg)
		}
		if err != nil {
			return err
		}
		return intake.Reply(ctx, nc, c, "You entered the giveaway.")
	}
}
