package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

const appealWait = 30 * 24 * time.Hour
const appealRetention = 180 * 24 * time.Hour

// A subject identifies one appeal. The ban key revision changes even when
// the same viewer is banned twice in rapid succession.
type appeal struct {
	UserID   string `json:"user_id"`
	User     string `json:"user"`
	Ban      uint64 `json:"ban"`
	Number   int    `json:"number"`
	Text     string `json:"text"`
	AtMS     int64  `json:"at_ms"`
	Decision string `json:"decision,omitempty"`
	Reply    string `json:"reply,omitempty"`
	UntilMS  int64  `json:"until_ms,omitempty"`
	seq      uint64
}
type appealStatus struct {
	Cases   []appeal `json:"cases"`
	Banned  bool     `json:"banned"`
	NextMS  int64    `json:"next_ms"`
	Pending bool     `json:"pending"`
}

// Serialize ban changes and appeals across chatd replicas. A crashed
// writer releases its lease when the bucket expires the key.
func (s *Service) lockBan(ctx context.Context, stream, user string) (func(), error) {
	key := banKey(stream, user)
	rev, err := s.banLocks.Create(ctx, key, nil)
	if errors.Is(err, jetstream.ErrKeyExists) {
		return nil, &refusal{409, "ban is being updated, retry shortly"}
	}
	if err != nil {
		return nil, err
	}
	return func() { _ = s.banLocks.Delete(ctx, key, jetstream.LastRevision(rev)) }, nil
}

func (s *Service) banRevision(ctx context.Context, stream, user string) (uint64, error) {
	entry, err := s.state.Get(ctx, banKey(stream, user))
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return entry.Revision(), nil
}

func (s *Service) cases(ctx context.Context, stream, user string) ([]appeal, error) {
	rows, err := read(ctx, s.appeals, "chatappeal."+user+".*.*."+stream)
	if err != nil {
		return nil, err
	}
	out := make([]appeal, len(rows))
	for i, row := range rows {
		if err := json.Unmarshal(row.Data(), &out[i]); err != nil {
			return nil, err
		}
		meta, err := row.Metadata()
		if err != nil {
			return nil, err
		}
		out[i].seq = meta.Sequence.Stream
	}
	return out, nil
}

func (s *Service) saveAppeal(ctx context.Context, stream string, a appeal) error {
	subject := fmt.Sprintf("chatappeal.%s.%d.%d.%s", a.UserID, a.Ban, a.Number, stream)
	opts := []jetstream.PublishOpt{jetstream.WithExpectLastSequencePerSubject(a.seq)}
	if a.Decision != "" {
		opts = append(opts, jetstream.WithMsgTTL(appealRetention))
	}
	data, err := json.Marshal(a)
	if err != nil {
		return err
	}
	_, err = s.js.Publish(ctx, subject, data, opts...)
	if errors.Is(err, jetstream.ErrKeyExists) {
		return &refusal{409, "appeal changed, refresh and try again"}
	}
	return err
}

func (s *Service) myAppeals(ctx context.Context, channel string, from caller, text string, submit bool, now time.Time) (appealStatus, error) {
	var out appealStatus
	stream, err := streamFor(channel)
	if err != nil {
		return out, err
	}
	if !userIDPattern.MatchString(from.id) {
		return out, &refusal{codeSignIn, "sign in to appeal"}
	}
	if submit {
		unlock, err := s.lockBan(ctx, stream, from.id)
		if err != nil {
			return out, err
		}
		defer unlock()
	}
	rev, err := s.banRevision(ctx, stream, from.id)
	if err != nil {
		return out, err
	}
	out.Banned = rev != 0
	out.Cases, err = s.cases(ctx, stream, from.id)
	if err != nil {
		return out, err
	}
	number := 1
	for _, a := range out.Cases {
		if a.Ban == rev {
			number = max(number, a.Number+1)
			out.Pending = out.Pending || a.Decision == ""
			out.NextMS = max(out.NextMS, a.AtMS+appealWait.Milliseconds())
		}
	}
	if !submit {
		return out, nil
	}
	if !out.Banned {
		return out, &refusal{codeForbidden, "only banned viewers can appeal"}
	}
	if out.Pending || now.UnixMilli() < out.NextMS {
		return out, &refusal{codeTooFast, "one open appeal per ban, at least 30 days apart"}
	}
	text, err = cleanText(text)
	if err != nil {
		return out, err
	}
	a := appeal{UserID: from.id, User: from.name, Ban: rev, Number: number, AtMS: now.UnixMilli(), Text: text}
	if err = s.saveAppeal(ctx, stream, a); err != nil {
		return out, err
	}
	out.Cases = append(out.Cases, a)
	out.Pending = true
	out.NextMS = now.Add(appealWait).UnixMilli()
	return out, nil
}

// An ordinary unban or a replacement ban ends the old review too.
func (s *Service) closeSuperseded(ctx context.Context, stream, user string, current uint64) error {
	rows, err := s.cases(ctx, stream, user)
	if err != nil {
		return err
	}
	for _, a := range rows {
		if a.Decision == "" && a.Ban != current {
			a.Decision = "superseded"
			if err := s.saveAppeal(ctx, stream, a); err != nil {
				return err
			}
		}
	}
	return nil
}

type appealReview struct {
	appeal
	ID      uint64      `json:"id"`
	Entry   *Action     `json:"entry,omitempty"`
	History UserHistory `json:"history"`
}

func (s *Service) appealInbox(ctx context.Context, channel string, by caller) ([]appealReview, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return nil, err
	}
	if !by.moderator() {
		return nil, &refusal{codeForbidden, "only moderators can review appeals"}
	}
	by.roomGrant = channel
	rows, err := s.cases(ctx, stream, "*")
	if err != nil {
		return nil, err
	}
	out := []appealReview{}
	for _, a := range rows {
		if a.Decision != "" || a.UserID == by.id {
			continue
		}
		history, err := s.userHistory(ctx, by, a.UserID)
		if err != nil {
			return nil, err
		}
		review := appealReview{appeal: a, ID: a.seq, History: history}
		// The ban may predate the most recent page of viewer history.
		actions, err := read(ctx, s.audit, auditUserSubject+a.UserID)
		if err != nil {
			return nil, err
		}
		for i := len(actions) - 1; i >= 0; i-- {
			entry, err := decodeAction(actions[i])
			if err != nil {
				return nil, err
			}
			if entry.Channel == channel && entry.Type == "ban" && (entry.BanRevision == a.Ban || entry.BanRevision == 0) {
				review.Entry = &entry
				break
			}
		}
		out = append(out, review)
	}
	return out, nil
}

func (s *Service) decideAppeal(ctx context.Context, by caller, args moderation, decision, text string, at time.Time) (appeal, error) {
	var a appeal
	stream, err := streamFor(args.Channel)
	if err != nil {
		return a, err
	}
	if !by.moderator() || args.UserID == by.id {
		return a, &refusal{codeForbidden, "only another moderator can decide"}
	}
	if !userIDPattern.MatchString(args.UserID) || args.AppealID == 0 {
		return a, &refusal{codeBadRequest, "choose an appeal"}
	}
	text, err = cleanText(text)
	if err != nil {
		return a, err
	}
	switch decision {
	case "keep", "unban":
	case "shorten":
		if args.Seconds < 1 || args.Seconds > int(MaxTimeout/time.Second) {
			return a, &refusal{codeBadRequest, "duration must be between one second and 14 days"}
		}
	default:
		return a, &refusal{codeBadRequest, "invalid decision"}
	}
	unlock, err := s.lockBan(ctx, stream, args.UserID)
	if err != nil {
		return a, err
	}
	defer unlock()
	rows, err := s.cases(ctx, stream, args.UserID)
	if err != nil {
		return a, err
	}
	for _, row := range rows {
		if row.seq == args.AppealID {
			a = row
			break
		}
	}
	rev, err := s.banRevision(ctx, stream, args.UserID)
	if err != nil {
		return a, err
	}
	if rev == 0 || a.Ban != rev || a.Decision != "" {
		return a, &refusal{409, "appeal or ban changed"}
	}
	a.Decision, a.Reply = decision, text
	if decision == "shorten" {
		a.UntilMS = at.Add(time.Duration(args.Seconds) * time.Second).UnixMilli()
	}
	event := Event{Type: "unban", Channel: args.Channel, AtMS: at.UnixMilli(), UserID: a.UserID}
	if decision != "keep" {
		timeout := timeoutKey(stream, a.UserID)
		if decision == "shorten" {
			_, err = s.state.Put(ctx, timeout, []byte(fmt.Sprint(a.UntilMS)))
		} else {
			err = s.state.Delete(ctx, timeout)
		}
		if err != nil {
			return a, err
		}
		if err = s.state.Delete(ctx, banKey(stream, a.UserID), jetstream.LastRevision(rev)); err != nil {
			return a, err
		}
	}
	if err = s.saveAppeal(ctx, stream, a); err != nil {
		return a, err
	}
	if decision != "keep" {
		if err = s.publish(stream, &event); err != nil {
			return a, err
		}
		if decision == "shorten" {
			event.Type, event.UntilMS = "timeout", a.UntilMS
			if err = s.publish(stream, &event); err != nil {
				return a, err
			}
		}
	}
	event.Type = "appeal"
	return a, s.record(ctx, Action{Event: event, RuleID: decision, BanRevision: rev, User: a.User, ModeratorID: by.id, Moderator: by.name})
}
