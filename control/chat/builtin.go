package chat

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func (s *Service) ServeReplies(nc *nats.Conn) error {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	video, err := s.js.CreateOrUpdateKeyValue(ctx, jetstream.KeyValueConfig{Bucket: "CHAT_VIDEO", TTL: 15 * time.Second})
	if err != nil {
		return err
	}
	_, err = nc.QueueSubscribe(intake.ReplySubject, "chat-replies", func(m *nats.Msg) {
		var reply intake.BotReply
		if json.Unmarshal(m.Data, &reply) != nil || !channelname.Valid(reply.Channel) || !userIDPattern.MatchString(reply.ID) {
			_ = m.Respond([]byte("invalid reply"))
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		// Both desk posts and commands compete for one expiring key across replicas.
		if reply.NowPlaying {
			_, err := video.Create(ctx, reply.Channel, nil)
			if errors.Is(err, jetstream.ErrKeyExists) {
				_ = m.Respond([]byte("cooldown"))
				return
			}
			if err != nil {
				_ = m.Respond([]byte("retry"))
				return
			}
		}
		_, err := s.SendAutomation(ctx, channelPrefix+reply.Channel+".hang", "builtin-"+reply.ID, reply.Text)
		// Respect a moderation refusal. Retrying a blocked post would keep
		// the command pending and could publish it after the block expires.
		var denied *refusal
		if err != nil && (!errors.As(err, &denied) || (reply.RetryRateLimit && denied.code == codeTooFast)) {
			_ = m.Respond([]byte("retry"))
			return
		}
		_ = m.Respond([]byte("ok"))
	})
	return err
}
