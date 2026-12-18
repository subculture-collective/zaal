package chat

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func (s *Service) ServeReplies(nc *nats.Conn) error {
	_, err := nc.QueueSubscribe(intake.ReplySubject, "chat-replies", func(m *nats.Msg) {
		var reply intake.BotReply
		if json.Unmarshal(m.Data, &reply) != nil || !channelname.Valid(reply.Channel) || !userIDPattern.MatchString(reply.ID) {
			_ = m.Respond([]byte("invalid reply"))
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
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
