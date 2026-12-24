package vod

// Telling a streamer that recordings are about to go (#898), so that they can download them
// first: in the dashboard, and by email once for each recording.

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
)

const (
	// soon is how long before a recording goes the dashboard says so.
	soon = 7 * 24 * time.Hour
	// warnAhead is how long before a recording goes the daily job sends an email. The next run
	// may be a little over a day later, so it leaves four days at least.
	warnAhead = 5 * 24 * time.Hour
	// warnTogether is how far ahead that email looks. A recording it does not name is a week or
	// more from its own, so a channel under the platform's limit gets one email a week at most.
	warnTogether = warnAhead + 7*24*time.Hour
	// warnListed is how many recordings an email names.
	warnListed = 20
)

// leaving is a recording that goes soon.
type leaving struct {
	ID        string     `json:"id"`
	Title     string     `json:"title,omitempty"`
	StartedAt *time.Time `json:"started_at"`
	At        time.Time  `json:"at"`
}

// WithWarnings lets the daily job send its emails, which link to the dashboard at publicURL.
func (h *Handler) WithWarnings(mailer auth.Mailer, publicURL string) *Handler {
	h.mailer, h.publicURL = mailer, strings.TrimSuffix(publicURL, "/")
	return h
}

// leaving returns those of a stream's recordings that go within this time, the first to go first.
// Those that YouTube has are not lost, so they are left out.
func (h *Handler) leaving(ctx context.Context, broadcast string, removals map[string]recordingRemoval, within time.Duration) ([]leaving, error) {
	uploads, err := h.uploadStates(ctx, broadcast)
	if err != nil {
		return nil, err
	}
	found := []leaving{}
	var ids []string
	for name, removal := range removals {
		if uploads[name] == "done" {
			continue
		}
		// One still being written goes later than this.
		if removal.At.Sub(h.now()) > within || h.now().Sub(removal.written) < staleAfter {
			continue
		}
		index, _, err := h.index(ctx, broadcast, name, sourceRendition)
		if err != nil {
			return nil, err
		}
		if len(index.Segments) == 0 {
			continue
		}
		found = append(found, leaving{ID: name, StartedAt: index.Segments[0].Capture, At: removal.At})
		ids = append(ids, name)
	}
	slices.SortFunc(found, func(a, b leaving) int {
		return cmp.Or(a.At.Compare(b.At), strings.Compare(a.ID, b.ID))
	})
	if len(ids) == 0 {
		return found, nil
	}
	stats, err := h.stats.seen(ctx, broadcast, ids)
	if err != nil {
		return nil, err
	}
	for i := range found {
		found[i].Title = stats[found[i].ID].title
	}
	return found, nil
}

// Warn emails every streamer whose recordings go soon, naming each recording in one email only.
// One channel's failure does not stop the others.
func (h *Handler) Warn(ctx context.Context) error {
	if h.store == nil || h.stats == nil || h.mailer == nil {
		return nil
	}
	rows, err := h.stats.db.Query(ctx, `SELECT u.name, u.email, coalesce(p.days, $1), coalesce(p.since, 'epoch')
		FROM users u LEFT JOIN recording_retention p ON p.user_id = u.id
		WHERE u.role IN ('streamer', 'admin') AND u.email_verified_at IS NOT NULL AND coalesce(p.warn, true)
		ORDER BY 1`, platformDays)
	if err != nil {
		return err
	}
	type streamer struct {
		name, email string
		retention
	}
	streamers, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (s streamer, err error) {
		err = row.Scan(&s.name, &s.email, &s.days, &s.since)
		return s, err
	})
	if err != nil {
		return err
	}
	var failed []error
	sent := 0
	for _, s := range streamers {
		warned, err := h.warn(ctx, s.name, s.email, s.retention)
		if warned {
			sent++
		}
		if err != nil {
			failed = append(failed, fmt.Errorf("%s: %w", s.name, err))
		}
	}
	log.Printf("vod: retention: warned %d streamers of recordings that go soon", sent)
	return errors.Join(failed...)
}

// warn sends one streamer the email that is due, if one is.
func (h *Handler) warn(ctx context.Context, name, email string, limit retention) (bool, error) {
	broadcast := auth.Broadcast(name)
	removals, err := h.removals(ctx, broadcast, limit)
	if err != nil {
		return false, err
	}
	due, err := h.leaving(ctx, broadcast, removals, warnTogether)
	if err != nil {
		return false, err
	}
	rows, err := h.stats.db.Query(ctx, "SELECT recording FROM recording_stats WHERE broadcast = $1 AND warned_at IS NOT NULL", broadcast)
	if err != nil {
		return false, err
	}
	warned, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return false, err
	}
	due = slices.DeleteFunc(due, func(r leaving) bool { return slices.Contains(warned, r.ID) })
	if len(due) == 0 || due[0].At.Sub(h.now()) > warnAhead {
		return false, nil
	}
	ids := make([]string, len(due))
	for i, r := range due {
		ids[i] = r.ID
	}
	// Marked first and committed only if it was sent, so that a database that cannot say so sends
	// nothing. leaving has made a row for each.
	err = pgx.BeginFunc(ctx, h.stats.db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "UPDATE recording_stats SET warned_at = $3 WHERE broadcast = $1 AND recording = ANY($2)",
			broadcast, ids, h.now()); err != nil {
			return err
		}
		return h.mailer.Send(ctx, warning(name, email, h.publicURL, limit.days, due))
	})
	return err == nil, err
}

// warning is the email about these recordings, the first to go first.
func warning(name, email, publicURL string, days int, due []leaving) auth.Message {
	const date = "2 January 2006"
	which, them := "A recording goes soon", "it"
	if len(due) > 1 {
		which, them = fmt.Sprintf("%d recordings go soon", len(due)), "them"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Hello %s,\n\nYour channel's recordings are deleted after %d days. Next to go:\n", name, days)
	for _, r := range due[:min(len(due), warnListed)] {
		title := r.Title
		if title == "" {
			title = "Past broadcast"
		}
		if r.StartedAt != nil {
			title += " of " + r.StartedAt.UTC().Format(date)
		}
		fmt.Fprintf(&b, "\n%s: deleted on %s", title, r.At.UTC().Format(date))
	}
	if more := len(due) - warnListed; more > 0 {
		fmt.Fprintf(&b, "\nand %d more", more)
	}
	fmt.Fprintf(&b, "\n\nTo keep %s, download %s before then:\n\n%s/desk#recordings\n\n"+
		"You can turn these emails off on the same page.", them, them, publicURL)
	return auth.Message{To: email, Subject: which + " from your Zaal channel", Text: b.String()}
}
