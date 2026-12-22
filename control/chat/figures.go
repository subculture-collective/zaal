// Moderation figures: how often a channel's chat was moderated over a stretch of time, and by
// whom. They are added up from the audit log when asked for; nothing else is collected.
package chat

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"slices"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

const (
	// FiguresWindows and figuresTime bound one count, as the log is shared by every channel and
	// the gateway gives up on a call after three seconds. A count that reaches either is partial.
	FiguresWindows = 100
	figuresTime    = 2 * time.Second
	// figuresSlack allows for an entry reaching the log a little after the time it carries.
	figuresSlack = time.Minute
)

// Tally counts a channel's moderation actions. There is no figure for the terms added to the
// screening rules: an entry records that the rules changed, not what changed in them.
type Tally struct {
	Deleted  int `json:"deleted"`
	Warns    int `json:"warns"`
	Timeouts int `json:"timeouts"`
	Bans     int `json:"bans"`
	Settings int `json:"settings"`
}

// add counts an entry of this type, and reports whether any figure counts it. Undoing
// something, as "unban" does, counts for nothing, and neither does "nuke": each message it
// removes has a "delete" entry of its own.
func (t *Tally) add(kind string) bool {
	switch kind {
	case "delete":
		t.Deleted++
	case "warn":
		t.Warns++
	case "timeout":
		t.Timeouts++
	case "ban":
		t.Bans++
	case "channel_info", "slow", "links", "followers", "emoteonly", "delay", "screening", "raidmode":
		t.Settings++
	default:
		return false
	}
	return true
}

func (t Tally) sum() int { return t.Deleted + t.Warns + t.Timeouts + t.Bans + t.Settings }

// ModeratorTally is one person's part of a channel's figures.
type ModeratorTally struct {
	ID string `json:"id"`
	// Name is their display name at their latest counted action.
	Name string `json:"name"`
	Tally
}

// Figures are a channel's moderation figures for a stretch of time.
type Figures struct {
	Total Tally `json:"total"`
	// Moderators are the people who did something counted, the busiest first.
	Moderators []ModeratorTally `json:"moderators"`
	// Automatic is what screening rules and raid mode did by themselves.
	Automatic Tally `json:"automatic"`
	// KeptFromMS is the oldest time the log still speaks for: it drops entries by age and size.
	KeptFromMS int64 `json:"kept_from_ms"`
	// CountedFromMS is set when the count stopped at its limit: it holds only what happened
	// from this time on.
	CountedFromMS int64 `json:"counted_from_ms,omitempty"`
}

// channelFigures adds up a channel's moderation actions in [fromMS, toMS). Whoever may read the
// channel's activity log may read them.
func (s *Service) channelFigures(ctx context.Context, by caller, channel string, fromMS, toMS int64) (Figures, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return Figures{}, err
	}
	if err := s.readsActivity(ctx, by, stream); err != nil {
		return Figures{}, err
	}
	if fromMS <= 0 || toMS <= fromMS {
		return Figures{}, &refusal{codeBadRequest, "choose a time range"}
	}
	info, err := s.audit.Info(ctx)
	if err != nil {
		return Figures{}, fmt.Errorf("read audit log: %w", err)
	}
	kept := time.Now().Add(-auditAge).UnixMilli()
	// Past its first entry, the log has dropped some, and may have dropped more than age
	// alone would.
	if info.State.FirstSeq > 1 && info.State.Msgs > 0 {
		kept = max(kept, info.State.FirstTime.UnixMilli())
	}
	figures := Figures{Moderators: []ModeratorTally{}, KeptFromMS: kept}
	if toMS <= kept {
		return figures, nil
	}
	before, err := s.auditSeqAt(ctx, time.UnixMilli(toMS).Add(figuresSlack))
	if err != nil {
		return Figures{}, err
	}
	people := map[string]*ModeratorTally{}
	start := time.Now()
read:
	for windows := 1; ; windows++ {
		actions, next, err := s.auditWindow(ctx, by, before)
		if err != nil {
			return Figures{}, err
		}
		// Newest first, so the first entry older than the range ends the count.
		for _, a := range actions {
			if a.AtMS < fromMS-figuresSlack.Milliseconds() {
				break read
			}
			if a.Channel != channel || a.AtMS < fromMS || a.AtMS >= toMS || !figures.Total.add(a.Type) {
				continue
			}
			// Screening rules name no moderator, and raid mode's own changes name "system".
			if a.ModeratorID == "" || a.ModeratorID == "system" {
				figures.Automatic.add(a.Type)
				continue
			}
			person := people[a.ModeratorID]
			if person == nil {
				person = &ModeratorTally{ID: a.ModeratorID, Name: a.Moderator}
				people[a.ModeratorID] = person
			}
			person.add(a.Type)
		}
		if next == 0 {
			break
		}
		if windows >= FiguresWindows || time.Since(start) >= figuresTime {
			// A full window came before next, so there is an oldest entry to name.
			if len(actions) > 0 {
				figures.CountedFromMS = max(actions[len(actions)-1].AtMS, fromMS)
			}
			break
		}
		before = next
	}
	for _, person := range slices.SortedFunc(maps.Values(people), func(a, b *ModeratorTally) int {
		return cmp.Or(b.sum()-a.sum(), cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID))
	}) {
		figures.Moderators = append(figures.Moderators, *person)
	}
	return figures, nil
}

// auditSeqAt returns the Seq of the first entry logged at or after t, or 0 if there is none.
func (s *Service) auditSeqAt(ctx context.Context, t time.Time) (uint64, error) {
	found, err := consume(ctx, s.audit, jetstream.ConsumerConfig{
		FilterSubject: auditSubject + ">",
		DeliverPolicy: jetstream.DeliverByStartTimePolicy,
		OptStartTime:  &t,
	}, 1)
	if err != nil || len(found) == 0 {
		return 0, err
	}
	meta, err := found[0].Metadata()
	if err != nil {
		return 0, fmt.Errorf("audit log: %w", err)
	}
	return meta.Sequence.Stream, nil
}
