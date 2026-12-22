package chat

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

// verifiedRule asks some chatters to have confirmed their email address before they send.
// It is part of a channel's screening rules.
type verifiedRule struct {
	// Who: "" (off), "all", "new" (accounts younger than Days) or "first" (no message
	// admitted in this channel before).
	Who  string `json:"who"`
	Days int    `json:"days,omitempty"`
}

const maxVerifiedDays = 90

func (r verifiedRule) valid() bool {
	switch r.Who {
	case "", "all", "first":
		return r.Days == 0
	case "new":
		return r.Days >= 1 && r.Days <= maxVerifiedDays
	}
	return false
}

// chattedKey marks that a user has had a message admitted in the channel, for the "first"
// rule. Every channel keeps it, so turning the rule on asks only people who never chatted.
func chattedKey(stream, userID string) string { return "chatted." + stream + "." + userID }

// chattedSeen saves a state write per message once a user is known to have chatted. A
// restart or a full set only costs a repeated Create, which is harmless.
type chattedSeen struct {
	mu   sync.Mutex
	keys map[string]struct{}
}

const chattedSeenMax = 100_000

func (c *chattedSeen) add(key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.keys[key]; ok {
		return false
	}
	if c.keys == nil || len(c.keys) >= chattedSeenMax {
		c.keys = map[string]struct{}{}
	}
	c.keys[key] = struct{}{}
	return true
}

// recordChatted notes the sender's first admitted message in the channel.
func (s *Service) recordChatted(ctx context.Context, stream, userID string) error {
	key := chattedKey(stream, userID)
	if userID == "" || !s.chatted.add(key) {
		return nil
	}
	_, err := s.state.Create(ctx, key, []byte{1})
	if errors.Is(err, jetstream.ErrKeyExists) {
		return nil
	}
	return err
}

// checkVerified refuses a sender the channel's rule asks to confirm their email address.
// The channel's streamer, moderators, VIPs and admins are never asked. Without controld nothing
// says who has confirmed, so the rule is off; a failed lookup refuses for a moment.
func (s *Service) checkVerified(ctx context.Context, stream string, from caller, now time.Time) error {
	if exempt(stream, from) || from.vip || s.control == nil {
		return nil
	}
	rules, err := s.rules(ctx, stream)
	if err != nil || rules.Verified.Who == "" {
		return err
	}
	if from.checked && from.verified {
		return nil
	}
	var reason string
	switch rules.Verified.Who {
	case "all":
		reason = "this channel asks chatters to confirm their email address first"
	case "new":
		age := time.Duration(rules.Verified.Days) * 24 * time.Hour
		if from.checked && now.Sub(time.UnixMilli(from.createdMS)) >= age {
			return nil
		}
		reason = fmt.Sprintf("this channel asks accounts under %s old to confirm their email address first", days(rules.Verified.Days))
	case "first":
		_, err := s.state.Get(ctx, chattedKey(stream, from.id))
		if err == nil {
			return nil
		}
		if !errors.Is(err, jetstream.ErrKeyNotFound) {
			return err
		}
		reason = "this channel asks new chatters to confirm their email address before their first message"
	}
	if !from.checked {
		return &refusal{codeTooFast, "could not check your email address; try again in a moment"}
	}
	return &refusal{codeUnverified, reason}
}

func days(n int) string {
	if n == 1 {
		return "1 day"
	}
	return fmt.Sprintf("%d days", n)
}
