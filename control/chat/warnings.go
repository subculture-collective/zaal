package chat

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

// Warning is returned only to the account that must acknowledge it.
type Warning struct {
	ID     string `json:"id"`
	Reason string `json:"reason"`
}

// Channel personal:#<user id> is NATS subject personal.#<user id>. A gateway subscribes each
// signed-in connection to its own account's, and lets no client ask for one
// (deploy/chat/centrifugo.json).
const personalSubject = "personal.#"

func warningKey(stream, id string) string { return "warning." + id + "." + stream }

// pendingWarning returns the warning a user has yet to acknowledge, or nil, and its revision.
func (s *Service) pendingWarning(ctx context.Context, stream, userID string) (*Warning, uint64, error) {
	entry, err := s.state.Get(ctx, warningKey(stream, userID))
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return nil, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	var w Warning
	if err = json.Unmarshal(entry.Value(), &w); err != nil {
		return nil, 0, err
	}
	return &w, entry.Revision(), nil
}

// warningChanged tells a user's open pages, on whichever gateways, to read their warning in the
// channel again. Call it after every write to the warning's key. The push carries no warning, so
// that one arriving late or out of order does no harm.
func (s *Service) warningChanged(channel, userID string) {
	data, err := json.Marshal(map[string]string{"type": "warning", "channel": channel})
	if err == nil {
		err = s.nc.Publish(personalSubject+userID, data)
	}
	if err != nil {
		// They still find it on joining again, or when a message of theirs is refused.
		log.Printf("chat: tell %s of a warning in %s: %v", userID, channel, err)
	}
}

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
	s.warningChanged(args.Channel, args.UserID)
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
	w, revision, err := s.pendingWarning(ctx, stream, from.id)
	if err != nil || w == nil {
		return Warning{}, err
	}
	if !ack {
		return *w, nil
	}
	if w.ID != id {
		return Warning{}, &refusal{codeBadRequest, "warning has changed"}
	}
	if err = s.state.Purge(ctx, warningKey(stream, from.id), jetstream.LastRevision(revision)); err != nil {
		return Warning{}, err
	}
	s.warningChanged(channel, from.id)
	return Warning{}, s.record(ctx, Action{Event: Event{Type: "ack", ID: id, Channel: channel, UserID: from.id, AtMS: at.UnixMilli()}, User: from.name, Moderator: from.name, ModeratorID: from.id})
}
