package chat

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

// Warning is returned only to the account that must acknowledge it.
type Warning struct {
	ID     string `json:"id"`
	Reason string `json:"reason"`
}

func warningKey(stream, id string) string { return "warning." + id + "." + stream }

func (s *Service) warn(ctx context.Context, stream string, by caller, args moderation, done *Action) error {
	if !userIDPattern.MatchString(args.UserID) || args.UserID == by.id {
		return &refusal{codeBadRequest, "choose another user"}
	}
	reason, err := cleanText(args.Reason)
	if err != nil {
		return err
	}
	w := Warning{ID: rand.Text(), Reason: reason}
	data, _ := json.Marshal(w)
	_, err = s.state.Create(ctx, warningKey(stream, args.UserID), data)
	if errors.Is(err, jetstream.ErrKeyExists) {
		return &refusal{codeBadRequest, "a warning is already pending"}
	}
	if err != nil {
		return err
	}
	done.ID, done.UserID, done.User = w.ID, args.UserID, s.userName(ctx, args.UserID)
	return nil
}

// An acknowledgement names the warning and compares its revision so a stale
// browser tab cannot clear a later warning. Never accept a client-supplied user.
func (s *Service) warning(ctx context.Context, channel string, from caller, ack bool, id string, at time.Time) (Warning, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return Warning{}, err
	}
	if from.id == "" {
		return Warning{}, &refusal{codeSignIn, "sign in first"}
	}
	key := warningKey(stream, from.id)
	entry, err := s.state.Get(ctx, key)
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return Warning{}, nil
	}
	if err != nil {
		return Warning{}, err
	}
	var w Warning
	if err = json.Unmarshal(entry.Value(), &w); err != nil {
		return Warning{}, err
	}
	if !ack {
		return w, nil
	}
	if w.ID != id {
		return Warning{}, &refusal{codeBadRequest, "warning has changed"}
	}
	if err = s.state.Purge(ctx, key, jetstream.LastRevision(entry.Revision())); err != nil {
		return Warning{}, err
	}
	return Warning{}, s.record(ctx, Action{Event: Event{Type: "ack", ID: id, Channel: channel, UserID: from.id, AtMS: at.UnixMilli()}, User: from.name, Moderator: from.name, ModeratorID: from.id})
}
