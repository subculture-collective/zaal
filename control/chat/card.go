package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
)

const (
	// CardSize is how many of a user's messages a card lists.
	CardSize = 20
	// cardKept is how many of a user's messages in a channel the card log
	// keeps, so that deletions leave a card full.
	cardKept = 2 * CardSize
	// cardBytes bounds the disk the card log uses.
	cardBytes = 64 << 20
	// maxCardName bounds a name a card is asked for, in bytes.
	maxCardName = 100
)

// Account names, as the account service allows them. A name of any other shape
// has no card log.
var cardNamePattern = regexp.MustCompile(`^[A-Za-z0-9_]{1,64}$`)

// cardSubjectFor is where a user's messages in a channel are kept for cards:
// by name, so that a mention finds them, and by account, so that a name that
// changed hands keeps its holders apart. It reports false for a name or account
// that cannot be part of a subject.
func cardSubjectFor(stream, name, userID string) (string, bool) {
	if !cardNamePattern.MatchString(name) || !userIDPattern.MatchString(userID) {
		return "", false
	}
	return cardSubject + stream + "." + strings.ToLower(name) + "." + userID, true
}

// Card is what a client shows when someone opens a user from a name in chat.
type Card struct {
	// UserID is the account, or empty if no recent message names it.
	UserID string `json:"user_id"`
	// Messages are the user's latest in the channel from the past day, newest
	// first, without deleted or held ones.
	Messages []Message `json:"messages"`
}

// card returns the latest messages of a user, named by account ID or, for a
// mention, by name in any letter case, in a channel. key says whose call it is,
// for the rate limit.
func (s *Service) card(ctx context.Context, channel, key, userID, name string, at time.Time) (Card, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return Card{}, err
	}
	if (userID == "") == (name == "") || (userID != "" && !userIDPattern.MatchString(userID)) || len(name) > maxCardName {
		return Card{}, &refusal{codeBadRequest, "need one user_id or name"}
	}
	if ok, wait := s.lookups.Allow(key, at); !ok {
		return Card{}, &refusal{codeTooFast, "you are opening cards too fast; try again in " + roundUp(wait)}
	}
	card := Card{Messages: []Message{}}
	// Each name the account used, or each account that used the name; each
	// subject holds at most cardKept, so a call costs the same on any channel.
	filter := cardSubject + stream + ".*." + userID
	if userID == "" {
		if !cardNamePattern.MatchString(name) {
			return card, nil
		}
		filter = cardSubject + stream + "." + strings.ToLower(name) + ".*"
	}
	logged, err := read(ctx, s.cards, filter)
	if err != nil {
		return Card{}, err
	}
	for _, raw := range logged {
		var msg Message
		if err := json.Unmarshal(raw.Data(), &msg); err != nil {
			return Card{}, fmt.Errorf("decode card log of %s: %w", channel, err)
		}
		// The chat delay still holds it back from viewers.
		if msg.waiting(at) {
			continue
		}
		msg.complete()
		card.Messages = append(card.Messages, msg)
	}
	// Held messages are logged when approved, out of order; those received in
	// the same millisecond stay in the order they were logged.
	slices.Reverse(card.Messages)
	slices.SortStableFunc(card.Messages, func(a, b Message) int { return cmp.Compare(b.ReceivedAtMS, a.ReceivedAtMS) })
	if len(card.Messages) > 0 {
		// A name may have been another account's before; the latest holder counts.
		card.UserID = card.Messages[0].UserID
		card.Messages = slices.DeleteFunc(card.Messages, func(m Message) bool { return m.UserID != card.UserID })
	}
	card.Messages = card.Messages[:min(len(card.Messages), CardSize)]
	return card, nil
}
