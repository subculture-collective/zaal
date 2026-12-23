package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"regexp"
	"strconv"
	"sync"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

const (
	// MaxTimeout and MaxSlowMode bound the durations moderators can set.
	MaxTimeout  = 14 * 24 * time.Hour
	MaxSlowMode = 10 * time.Minute
)

// Event is a moderator action. It is published on the channel it applies to at
// once, and its Type tells it apart from a batch of messages.
type Event struct {
	// Type is "delete", "timeout", "ban", "unban", "slow", "approve", "reject",
	// "links", "followers", "emoteonly", "delay" or "clear".
	Type    string `json:"type"`
	Channel string `json:"channel"`
	// ID is the deleted, approved or rejected message.
	ID string `json:"id,omitempty"`
	// UserID is who was timed out, banned or unbanned, or whose message was
	// deleted if the service still had it.
	UserID string `json:"user_id,omitempty"`
	// UntilMS is when a time-out ends, in Unix milliseconds.
	UntilMS int64 `json:"until_ms,omitempty"`
	// SlowSeconds is the channel's new slow mode interval; 0 turns it off.
	SlowSeconds *int `json:"slow_seconds,omitempty"`
	// HoldLinks is whether the channel now holds messages with links for review.
	HoldLinks *bool `json:"hold_links,omitempty"`
	// FollowersOnly is whether only followers can now chat, and FollowersSeconds,
	// while it is on, how long they must have followed.
	FollowersOnly    *bool `json:"followers_only,omitempty"`
	FollowersSeconds *int  `json:"followers_seconds,omitempty"`
	// EmoteOnly is whether messages may now hold only emotes and emoji.
	EmoteOnly *bool `json:"emote_only,omitempty"`
	// DelaySeconds is the channel's new chat delay; 0 turns it off.
	DelaySeconds *int `json:"delay_seconds,omitempty"`
	// By is the display name of the moderator who cleared chat. Clients show it
	// to moderators only.
	By string `json:"by,omitempty"`
	// AtMS is when the chat service received the action, in Unix milliseconds.
	AtMS int64 `json:"at_ms"`
}

var (
	// Message IDs come from crypto/rand.Text.
	messageIDPattern = regexp.MustCompile(`^[A-Z2-7]{26}$`)
	// Account IDs are UUIDs; this keeps them usable in a bucket key.
	userIDPattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)
)

// moderation is the arguments of a moderator's call.
type moderation struct {
	Warning  string `json:"warning"`
	AppealID uint64 `json:"appeal_id"`
	Reason   string `json:"reason"`
	Channel  string `json:"channel"`
	ID       string `json:"id"`
	UserID   string `json:"user_id"`
	Seconds  int    `json:"seconds"`
	// Hold turns the channel's link rule on or off.
	Hold *bool `json:"hold"`
	// On turns followers-only or emote-only chat on or off; for followers-only chat,
	// Seconds is then the follow age.
	On *bool `json:"on"`
	// Before asks for the page of the audit log before this entry.
	Before uint64 `json:"before"`
}

// moderate carries out a moderator action, publishes it on the channel and
// adds it to the audit log.
func (s *Service) moderate(ctx context.Context, action string, by caller, args moderation, at time.Time) (Event, error) {
	stream, err := streamFor(args.Channel)
	if err != nil {
		return Event{}, err
	}
	if !by.moderator() {
		return Event{}, &refusal{codeForbidden, "only moderators can do that"}
	}
	if args.Warning != "" {
		if action != "ban" || args.UserID != "" {
			return Event{}, &refusal{codeBadRequest, "invalid warning"}
		}
		args.UserID, err = s.warningBan(ctx, stream, by.id, args.Warning, "", "check-ban")
		if err != nil {
			return Event{}, err
		}
	}
	done := Action{Event: Event{Type: action, Channel: args.Channel, AtMS: at.UnixMilli()}, ModeratorID: by.id, Moderator: by.name}

	switch action {
	case "note":
		if !userIDPattern.MatchString(args.UserID) || args.UserID == by.id {
			return Event{}, &refusal{codeBadRequest, "choose another user"}
		}
		done.UserID, done.User = args.UserID, s.userName(ctx, args.UserID)
		done.Note, err = cleanText(args.Reason)
	case "warn":
		err = s.warn(ctx, stream, by, args, &done)
	case "delete":
		err = s.delete(ctx, stream, args, &done)
	case "slow":
		err = s.setSlowMode(ctx, stream, args.Seconds, &done.Event)
	case "links":
		err = s.setLinkRule(ctx, stream, args.Hold, &done.Event)
	case "followers":
		err = s.setFollowers(ctx, stream, args, &done.Event)
	case "emoteonly":
		err = s.setEmoteOnly(ctx, stream, args.On, &done.Event)
	case "delay":
		err = s.setDelay(ctx, stream, args.Seconds, &done.Event)
	case "approve", "reject":
		err = s.decide(ctx, stream, args, &done)
	case "clear":
		done.By = by.name
		err = s.clearChat(ctx, stream, &done.Event)
	default:
		err = s.restrict(ctx, stream, by, args, at, &done)
	}
	if err != nil {
		return Event{}, err
	}
	log.Printf("chat: moderator %s: %s in %s (message %q, user %q, %d s)",
		by.id, action, args.Channel, done.ID, done.UserID, args.Seconds)
	// The action has happened; if the audit log fails, the line above still has it.
	if err := s.record(ctx, done); err != nil {
		return Event{}, err
	}
	if args.Warning != "" {
		if _, err = s.warningBan(ctx, stream, by.id, args.Warning, args.UserID, "confirm-ban"); err != nil {
			return Event{}, &refusal{codeBadRequest, "ban applied but warning review could not be saved"}
		}
	}
	return done.Event, nil
}

// delete records the deletion, tells every client and erases the message from
// the channel's log and the user's, or from the review queue. A message too old
// for the channel's log is erased from the user's if the call names the user,
// and is still removed from screens.
func (s *Service) delete(ctx context.Context, stream string, args moderation, done *Action) error {
	if !messageIDPattern.MatchString(args.ID) {
		return &refusal{codeBadRequest, "invalid message id"}
	}
	if args.UserID != "" && !userIDPattern.MatchString(args.UserID) {
		return &refusal{codeBadRequest, "invalid user id"}
	}
	done.ID = args.ID
	// Out of the queue first, so that it can no longer be approved.
	held, err := s.unhold(ctx, stream, args.ID)
	if err != nil {
		return err
	}
	// Found before the deletion is published, so the event can say whose message it was.
	logged, msg, err := find(ctx, s.history, logSubject+stream, args.ID)
	if err != nil {
		return err
	}
	if msg == nil {
		msg = held
	}
	owner := args.UserID
	if msg != nil {
		owner = msg.UserID
	}
	var copies []uint64
	if userIDPattern.MatchString(owner) {
		var copied *Message
		if copies, copied, err = find(ctx, s.users, userSubject+owner, args.ID); err != nil {
			return err
		}
		if msg == nil && copied != nil && copied.Channel == args.Channel {
			msg = copied
		} else if msg == nil {
			copies = nil // Another channel's message, or none.
		}
	}
	var carded []uint64
	if msg != nil {
		done.UserID, done.User = msg.UserID, msg.User
		if subject, ok := cardSubjectFor(stream, msg.User, msg.UserID); ok {
			if carded, _, err = find(ctx, s.cards, subject, args.ID); err != nil {
				return err
			}
		}
	}
	data, err := json.Marshal(done.Event)
	if err != nil {
		return err
	}
	// From here on history leaves the message out, even if erasing it fails.
	if _, err := s.js.Publish(ctx, deletedSubject+stream, data); err != nil {
		return fmt.Errorf("record deletion: %w", err)
	}
	// Out of the next batch first, so no batch holds it after the event.
	s.batches.remove(stream, args.ID)
	if err := s.publish(stream, &done.Event); err != nil {
		return err
	}
	return errors.Join(erase(ctx, s.history, logged), erase(ctx, s.users, copies), erase(ctx, s.cards, carded),
		s.eraseReplay(ctx, stream, args.ID))
}

// eraseReplay removes a message from the replay log.
func (s *Service) eraseReplay(ctx context.Context, stream, id string) error {
	raw, err := s.replays.GetLastMsgForSubject(ctx, replaySubject+stream+"."+id)
	if errors.Is(err, jetstream.ErrMsgNotFound) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("find message for replay: %w", err)
	}
	return erase(ctx, s.replays, []uint64{raw.Sequence})
}

// find returns the sequence numbers of the message with this ID on a subject,
// and the message, or nil if the subject does not hold it.
func find(ctx context.Context, stream jetstream.Stream, subject, id string) ([]uint64, *Message, error) {
	logged, err := read(ctx, stream, subject)
	if err != nil {
		return nil, nil, err
	}
	var seqs []uint64
	var found *Message
	for _, raw := range logged {
		var msg Message
		if err := json.Unmarshal(raw.Data(), &msg); err != nil {
			return nil, nil, fmt.Errorf("decode %s: %w", subject, err)
		}
		if msg.ID != id {
			continue
		}
		meta, err := raw.Metadata()
		if err != nil {
			return nil, nil, err
		}
		seqs, found = append(seqs, meta.Sequence.Stream), &msg
	}
	return seqs, found, nil
}

// erase overwrites and removes messages from a stream.
func erase(ctx context.Context, stream jetstream.Stream, seqs []uint64) error {
	for _, seq := range seqs {
		if err := stream.SecureDeleteMsg(ctx, seq); err != nil {
			// Newer messages, or another moderator, may have removed it already.
			if _, got := stream.GetMsg(ctx, seq); !errors.Is(got, jetstream.ErrMsgNotFound) {
				return fmt.Errorf("erase message: %w", err)
			}
		}
	}
	return nil
}

// restrict times out, bans or unbans a user in a channel.
func (s *Service) restrict(ctx context.Context, stream string, by caller, args moderation, at time.Time, done *Action) error {
	if !userIDPattern.MatchString(args.UserID) {
		return &refusal{codeBadRequest, "invalid user id"}
	}
	if args.UserID == by.id {
		return &refusal{codeBadRequest, "you cannot do that to yourself"}
	}
	event := &done.Event
	event.UserID = args.UserID
	if event.Type == "ban" || event.Type == "unban" {
		unlock, err := s.lockBan(ctx, stream, args.UserID)
		if err != nil {
			return err
		}
		defer unlock()
	}
	ban, timeout := banKey(stream, args.UserID), timeoutKey(stream, args.UserID)
	var err error
	switch event.Type {
	case "ban":
		done.BanRevision, err = s.state.Put(ctx, ban, nil)
	case "timeout":
		duration := time.Duration(args.Seconds) * time.Second
		if args.Seconds < 1 || args.Seconds > int(MaxTimeout/time.Second) {
			return &refusal{codeBadRequest, fmt.Sprintf("seconds must be 1 to %d", int(MaxTimeout/time.Second))}
		}
		event.UntilMS = at.Add(duration).UnixMilli()
		_, err = s.state.Put(ctx, timeout, strconv.AppendInt(nil, event.UntilMS, 10))
	case "unban": // Lifts a time-out too.
		err = errors.Join(s.state.Delete(ctx, ban), s.state.Delete(ctx, timeout))
	}
	if err != nil {
		return fmt.Errorf("%s: %w", event.Type, err)
	}
	if event.Type != "unban" {
		if err := s.clearUser(ctx, stream, event); err != nil {
			return err
		}
	}
	if event.Type == "unban" || event.Type == "ban" {
		if err := s.closeSuperseded(ctx, stream, args.UserID, done.BanRevision); err != nil {
			log.Printf("chat: closing superseded appeals: %v", err)
		}
	}
	done.User = s.userName(ctx, args.UserID)
	return s.publish(stream, event)
}

// clearUser takes the messages a timed-out or banned user sent before the
// action off screens. It records the action with the channel's deletions, so
// that history leaves those messages out, and takes them out of the next
// batch; clients remove the ones they show when the action arrives. The logs
// keep them, so moderators can still read them in the user's history.
func (s *Service) clearUser(ctx context.Context, stream string, event *Event) error {
	data, err := json.Marshal(event)
	if err != nil {
		return err
	}
	if _, err := s.js.Publish(ctx, deletedSubject+stream, data); err != nil {
		return fmt.Errorf("record %s: %w", event.Type, err)
	}
	return s.withdraw(ctx, stream, s.batches.removeUser(stream, event.UserID, event.AtMS))
}

// clearChat takes every message received up to the action off screens. It
// records when, so that history leaves those messages out, and takes them out
// of the next batch; clients remove the ones they show when the action
// arrives. The logs keep them, so moderators can still read them in each
// user's history.
func (s *Service) clearChat(ctx context.Context, stream string, event *Event) error {
	if _, err := s.state.Put(ctx, clearedKey(stream), strconv.AppendInt(nil, event.AtMS, 10)); err != nil {
		return fmt.Errorf("clear chat: %w", err)
	}
	removed := s.batches.removeUntil(stream, event.AtMS)
	if err := s.publish(stream, event); err != nil {
		return err
	}
	return s.withdraw(ctx, stream, removed)
}

// setSlowMode makes everyone but moderators wait between messages in a channel.
func (s *Service) setSlowMode(ctx context.Context, stream string, seconds int, event *Event) error {
	if seconds < 0 || seconds > int(MaxSlowMode/time.Second) {
		return &refusal{codeBadRequest, fmt.Sprintf("seconds must be 0 to %d", int(MaxSlowMode/time.Second))}
	}
	event.SlowSeconds = &seconds
	if _, err := s.state.Put(ctx, slowKey(stream), strconv.AppendInt(nil, int64(seconds), 10)); err != nil {
		return fmt.Errorf("set slow mode: %w", err)
	}
	return s.publishMode(ctx, stream, true)
}

// publish sends a moderator action to the channel's clients.
func (s *Service) publish(stream string, event *Event) error {
	data, err := json.Marshal(event)
	if err != nil {
		return err
	}
	if err := s.nc.Publish(liveSubject+stream, data); err != nil {
		return fmt.Errorf("publish %s: %w", event.Type, err)
	}
	return nil
}

// checkRestrictions refuses a user who is banned from the channel or timed out.
func (s *Service) checkRestrictions(ctx context.Context, stream, userID string, now time.Time) error {
	if _, err := s.state.Get(ctx, warningKey(stream, userID)); err == nil {
		return &refusal{codeWarned, "acknowledge your warning before chatting"}
	} else if !errors.Is(err, jetstream.ErrKeyNotFound) {
		return err
	}
	if _, found, err := s.get(ctx, banKey(stream, userID)); err != nil || found {
		if found {
			return &refusal{codeBanned, "you are banned from this channel"}
		}
		return err
	}
	until, _, err := s.get(ctx, timeoutKey(stream, userID))
	if err != nil {
		return err
	}
	if wait := time.UnixMilli(until).Sub(now); wait > 0 {
		return &refusal{codeTimedOut, "you are timed out for another " + roundUp(wait)}
	}
	return nil
}

// checkSlowMode refuses a message sent too soon after the user's last one, and
// otherwise counts this one.
func (s *Service) checkSlowMode(ctx context.Context, stream, userID string, now time.Time) error {
	seconds, _, err := s.mode(ctx, stream, true)
	if err != nil || seconds <= 0 {
		return err
	}
	every := time.Duration(seconds) * time.Second
	if wait := s.slow.take(stream+" "+userID, every, now); wait > 0 {
		return &refusal{codeTooFast, fmt.Sprintf("slow mode: one message every %s; try again in %s", every, roundUp(wait))}
	}
	return nil
}

// roomRules reads the channel's rules, which are the same for every caller.
func (s *Service) roomRules(ctx context.Context, stream string) (Room, error) {
	var room Room
	seconds, _, err := s.mode(ctx, stream, true)
	if err != nil {
		return Room{}, err
	}
	room.SlowSeconds = int(seconds)
	if _, room.HoldLinks, err = s.get(ctx, linksKey(stream)); err != nil {
		return Room{}, err
	}
	if _, room.EmoteOnly, err = s.get(ctx, emoteOnlyKey(stream)); err != nil {
		return Room{}, err
	}
	delay, err := s.delay(ctx, stream)
	if err != nil {
		return Room{}, err
	}
	room.DelaySeconds = int(delay / time.Second)
	room.FollowersOnly, room.FollowersSeconds, err = s.followersMode(ctx, stream)
	return room, err
}

// room adds to the channel's rules the caller's standing at now.
func (s *Service) room(ctx context.Context, stream string, room Room, from caller, now time.Time) (Room, error) {
	room.UserID, room.Moderator, room.VIP = from.id, from.moderator(), from.vip
	s.followersRoom(ctx, stream, from, now, &room)
	if from.id == "" {
		return room, nil
	}
	var err error
	if room.Warning, _, err = s.pendingWarning(ctx, stream, from.id); err != nil {
		return Room{}, err
	}
	if _, room.Banned, err = s.get(ctx, banKey(stream, from.id)); err != nil {
		return Room{}, err
	}
	until, _, err := s.get(ctx, timeoutKey(stream, from.id))
	if err != nil {
		return Room{}, err
	}
	room.TimeoutMS = max(0, time.UnixMilli(until).Sub(now).Milliseconds())
	if room.SlowSeconds > 0 && !room.Moderator && !room.VIP {
		wait := s.slow.wait(stream+" "+from.id, time.Duration(room.SlowSeconds)*time.Second, now)
		room.SlowWaitMS = wait.Milliseconds()
	}
	return room, nil
}

// get reads a number from the state bucket; an empty value reads as 0.
func (s *Service) get(ctx context.Context, key string) (int64, bool, error) {
	entry, err := s.state.Get(ctx, key)
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("read %s: %w", key, err)
	}
	if len(entry.Value()) == 0 {
		return 0, true, nil
	}
	n, err := strconv.ParseInt(string(entry.Value()), 10, 64)
	if err != nil {
		return 0, false, fmt.Errorf("read %s: %w", key, err)
	}
	return n, true, nil
}

// Keys put the user before the stream, whose name may contain dots.
func banKey(stream, userID string) string     { return "ban." + userID + "." + stream }
func timeoutKey(stream, userID string) string { return "timeout." + userID + "." + stream }
func slowKey(stream string) string            { return "slow." + stream }
func clearedKey(stream string) string         { return "cleared." + stream }

// pacer remembers when each user last sent in a channel in slow mode. It is
// kept in memory, so each chat service instance counts on its own.
type pacer struct {
	mu     sync.Mutex
	last   map[string]time.Time
	pruned time.Time
}

// wait returns how long the key must still wait at now, without counting a
// message.
func (p *pacer) wait(key string, every time.Duration, now time.Time) time.Duration {
	p.mu.Lock()
	defer p.mu.Unlock()
	if at, ok := p.last[key]; ok {
		return max(0, every-now.Sub(at))
	}
	return 0
}

// take counts a message at now and returns 0, or, if the key's last one was
// less than every ago, returns the time left.
func (p *pacer) take(key string, every time.Duration, now time.Time) time.Duration {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.last == nil {
		p.last = map[string]time.Time{}
	}
	if now.Sub(p.pruned) > MaxSlowMode {
		for k, at := range p.last {
			if now.Sub(at) > MaxSlowMode {
				delete(p.last, k)
			}
		}
		p.pruned = now
	}
	if at, ok := p.last[key]; ok {
		if wait := every - now.Sub(at); wait > 0 {
			return wait
		}
	}
	p.last[key] = now
	return 0
}

// CanEarn checks the same live restrictions as chat. Warnings only affect posting.
func CanEarn(ctx context.Context, js jetstream.JetStream, stream, user string) (bool, error) {
	state, err := js.KeyValue(ctx, stateBucket)
	if err != nil {
		return false, err
	}
	s := Service{state: state}
	if _, banned, err := s.get(ctx, banKey(stream, user)); err != nil || banned {
		return false, err
	}
	until, _, err := s.get(ctx, timeoutKey(stream, user))
	return until <= time.Now().UnixMilli(), err
}
