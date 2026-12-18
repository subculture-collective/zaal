package chat

import (
	"context"
	"errors"
	"log"
	"strconv"
	"strings"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

const raidPrefix = "raid."
const raidAge = 24 * time.Hour

func (s *Service) raidAdmission(ctx context.Context, stream string, from caller, now time.Time) error {
	until, _, err := s.get(ctx, raidPrefix+stream)
	if err != nil {
		return err
	}
	if until <= now.UnixMilli() {
		rules, err := s.rules(ctx, stream)
		if err != nil {
			return err
		}
		if rules.RaidThreshold == 0 || s.control == nil {
			return nil
		}
		result, err := s.control.moderators(ctx, ownerOf(stream), from.id, "arrival", "")
		if err != nil {
			return err
		}
		if result.Arrivals <= rules.RaidThreshold {
			return nil
		}
		on := true
		if _, err = s.raidMode(ctx, caller{id: "system", name: "Channel rules", role: "moderator"}, channelPrefix+stream, &on, now); err != nil {
			return err
		}
	}
	if from.createdMS == 0 || now.Sub(time.UnixMilli(from.createdMS)) < raidAge {
		return &refusal{codeForbidden, "raid mode requires a day-old account"}
	}
	return nil
}

// Raid mode is a temporary floor. Changes to the normal rules during a raid
// survive expiry, and a stricter existing rule is never weakened.
func (s *Service) mode(ctx context.Context, stream string, slow bool) (int64, bool, error) {
	key := followersKey(stream)
	if slow {
		key = slowKey(stream)
	}
	value, on, err := s.get(ctx, key)
	if err != nil || ownerOf(stream) == "" {
		return value, on, err
	}
	until, _, err := s.get(ctx, raidPrefix+stream)
	if until > time.Now().UnixMilli() {
		on = true
		if slow {
			value = max(value, 10)
		}
	}
	return value, on, err
}

func (s *Service) publishMode(ctx context.Context, stream string, slow bool) error {
	value, on, err := s.mode(ctx, stream, slow)
	if err != nil {
		return err
	}
	seconds := int(value)
	event := Event{Channel: channelPrefix + stream, AtMS: time.Now().UnixMilli()}
	if slow {
		event.Type = "slow"
		event.SlowSeconds = &seconds
	} else {
		event.Type = "followers"
		event.FollowersOnly = &on
		if on {
			event.FollowersSeconds = &seconds
		}
	}
	return s.publish(stream, &event)
}

func (s *Service) raidMode(ctx context.Context, by caller, channel string, on *bool, now time.Time) (Event, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return Event{}, err
	}
	if !by.moderator() {
		return Event{}, &refusal{codeForbidden, "only moderators can do that"}
	}
	if ownerOf(stream) == "" || s.follows == nil {
		return Event{}, &refusal{codeBadRequest, "raid mode needs a channel with follows"}
	}
	key := raidPrefix + stream
	event := Event{Channel: channel, Type: "raidmode", AtMS: now.UnixMilli()}
	if on == nil {
		event.UntilMS, _, err = s.get(ctx, key)
		return event, err
	}
	if *on {
		rules, err := s.rules(ctx, stream)
		if err != nil {
			return Event{}, err
		}
		seconds := rules.RaidSeconds
		if seconds == 0 {
			seconds = 600
		}
		event.UntilMS = now.Add(time.Duration(seconds) * time.Second).UnixMilli()
		rev, err := s.state.Create(ctx, key, strconv.AppendInt(nil, event.UntilMS, 10))
		if errors.Is(err, jetstream.ErrKeyExists) {
			return s.raidMode(ctx, by, channel, nil, now)
		}
		if err != nil {
			return Event{}, err
		}
		s.scheduleEnd(stream, rev, event.UntilMS)
	} else {
		entry, err := s.state.Get(ctx, key)
		if errors.Is(err, jetstream.ErrKeyNotFound) {
			return event, nil
		}
		if err != nil {
			return Event{}, err
		}
		if err = s.state.Purge(ctx, key, jetstream.LastRevision(entry.Revision())); err != nil {
			return Event{}, err
		}
	}
	return event, s.announceRaid(ctx, stream, by, event)
}

func (s *Service) announceRaid(ctx context.Context, stream string, by caller, event Event) error {
	return errors.Join(s.record(ctx, Action{Event: event, ModeratorID: by.id, Moderator: by.name}),
		s.publishMode(ctx, stream, true), s.publishMode(ctx, stream, false), s.publish(stream, &event))
}

func (s *Service) scheduleEnd(stream string, rev uint64, until int64) {
	go func() {
		select {
		case <-s.closing:
			return
		case <-time.After(time.Until(time.UnixMilli(until))):
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		// Another moderator or replica may already have stopped this raid.
		if err := s.state.Purge(ctx, raidPrefix+stream, jetstream.LastRevision(rev)); err != nil {
			return
		}
		event := Event{Channel: channelPrefix + stream, Type: "raidmode", AtMS: time.Now().UnixMilli()}
		if err := s.announceRaid(ctx, stream, caller{name: "Channel rules", id: "system"}, event); err != nil {
			log.Printf("end raid mode: %v", err)
		}
	}()
}

func (s *Service) resumeRaids(ctx context.Context) error {
	keys, err := s.state.ListKeysFiltered(ctx, raidPrefix+">")
	if err != nil {
		return err
	}
	defer keys.Stop()
	for key := range keys.Keys() {
		entry, err := s.state.Get(ctx, key)
		if errors.Is(err, jetstream.ErrKeyNotFound) {
			continue
		}
		if err != nil {
			return err
		}
		until, err := strconv.ParseInt(string(entry.Value()), 10, 64)
		if err != nil {
			return err
		}
		s.scheduleEnd(strings.TrimPrefix(key, raidPrefix), entry.Revision(), until)
	}
	return nil
}
