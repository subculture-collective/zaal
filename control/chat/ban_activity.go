package chat

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

// BanActivity describes a published user message in a currently banned
// account's room. No content or private moderation records leave chat.
type BanActivity struct {
	Channel            string
	Revision           uint64
	BannedAt, PostedAt time.Time
}

// ActivityDuringBan checks the live ban key, including its creation time.
// Unbans and successful appeals remove the key. A replacement starts anew.
func ActivityDuringBan(ctx context.Context, js jetstream.JetStream, banned, candidate, name string, after, before time.Time) ([]BanActivity, error) {
	if !userIDPattern.MatchString(banned) || !userIDPattern.MatchString(candidate) || banned == candidate {
		return nil, nil
	}
	users, err := js.Stream(ctx, userLogStream)
	if err != nil {
		return nil, err
	}
	state, err := js.KeyValue(ctx, stateBucket)
	if err != nil {
		return nil, err
	}
	rows, err := read(ctx, users, userSubject+candidate)
	if err != nil {
		return nil, err
	}
	var result []BanActivity
	seen := make(map[string]bool)
	for _, row := range slices.Backward(rows) {
		var msg Message
		if err := json.Unmarshal(row.Data(), &msg); err != nil {
			return nil, err
		}
		at := time.UnixMilli(msg.ReceivedAtMS).UTC()
		if msg.UserID != candidate || msg.User != name || msg.Pending || msg.RuleID != "" || seen[msg.Channel] ||
			!at.After(after) || at.UnixMilli() >= before.UnixMilli() {
			continue
		}
		// An approval can publish a held message long after receipt.
		meta, err := row.Metadata()
		if err != nil {
			return nil, err
		}
		if !meta.Timestamp.Before(before) {
			continue
		}
		stream, err := streamFor(msg.Channel)
		if err != nil {
			continue
		}
		seen[msg.Channel] = true
		ban, err := state.Get(ctx, banKey(stream, banned))
		if errors.Is(err, jetstream.ErrKeyNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if at.After(ban.Created()) {
			result = append(result, BanActivity{msg.Channel, ban.Revision(), ban.Created().UTC(), at})
		}
	}
	return result, nil
}
