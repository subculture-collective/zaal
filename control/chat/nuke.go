package chat

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/nats-io/nats.go/jetstream"
)

const nukeWindow = 5 * time.Minute

type deletionPlan struct {
	Actor   string
	Channel string
	Phrase  string
	IDs     []string
}

func (s *Service) nuke(ctx context.Context, by caller, method, channel, phrase, token string, at time.Time) (any, error) {
	if !by.moderator() {
		return nil, &refusal{codeForbidden, "only moderators can do that"}
	}
	if _, err := streamFor(channel); err != nil {
		return nil, err
	}
	if method == "chat:nuke_confirm" {
		return s.confirmNuke(ctx, by, channel, token, at)
	}
	phrase = strings.TrimSpace(phrase)
	if phrase == "" || len([]rune(phrase)) > 100 {
		return nil, &refusal{codeBadRequest, "enter a phrase of 1 to 100 characters"}
	}
	history, err := s.recent(ctx, channel, by)
	if err != nil {
		return nil, err
	}
	plan := deletionPlan{Actor: by.id, Channel: channel, Phrase: phrase}
	result := struct {
		Preview  string    `json:"preview"`
		Messages []Message `json:"messages"`
	}{Messages: []Message{}}
	needle := strings.ToLower(phrase)
	for _, m := range history.Messages {
		if m.ReceivedAtMS < at.Add(-nukeWindow).UnixMilli() || m.ReceivedAtMS > at.UnixMilli() || !strings.Contains(strings.ToLower(m.Text), needle) {
			continue
		}
		if len(plan.IDs) == 20 {
			return nil, &refusal{codeBadRequest, "more than 20 matches, narrow the phrase"}
		}
		plan.IDs = append(plan.IDs, m.ID)
		result.Messages = append(result.Messages, m)
	}
	if len(plan.IDs) > 0 {
		result.Preview = uuid.NewString()
		data, err := json.Marshal(plan)
		if err != nil {
			return nil, err
		}
		if _, err = s.previews.Create(ctx, result.Preview, data); err != nil {
			return nil, err
		}
	}
	return result, nil
}

func (s *Service) confirmNuke(ctx context.Context, by caller, channel, token string, at time.Time) (any, error) {
	invalid := &refusal{codeBadRequest, "invalid or expired preview"}
	if uuid.Validate(token) != nil {
		return nil, invalid
	}
	entry, err := s.previews.Get(ctx, token)
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return nil, invalid
	}
	if err != nil {
		return nil, err
	}
	var plan deletionPlan
	if err = json.Unmarshal(entry.Value(), &plan); err != nil {
		return nil, err
	}
	if plan.Actor != by.id || plan.Channel != channel || time.Since(entry.Created()) >= time.Minute {
		return nil, invalid
	}
	// Claim this revision before deleting anything, including across replicas.
	if err = s.previews.Purge(ctx, token, jetstream.LastRevision(entry.Revision())); err != nil {
		return nil, invalid
	}
	done := Action{Event: Event{Type: "nuke", Channel: channel, AtMS: at.UnixMilli()}, ModeratorID: by.id, Moderator: by.name, Phrase: plan.Phrase, WindowSeconds: int(nukeWindow / time.Second)}
	users := map[string]bool{}
	for _, id := range plan.IDs {
		var event Event
		event, err = s.moderate(ctx, "delete", by, moderation{Channel: channel, ID: id}, at)
		if err != nil {
			break
		}
		done.Affected++
		users[event.UserID] = true
	}
	done.Users = len(users)
	return done, errors.Join(err, s.record(ctx, done))
}
