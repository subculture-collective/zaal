package intake

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/nats-io/nats.go"
)

// Only the internal control service sends replies. A queue group selects one
// chatd, which applies the same moderation rules as other Zaal messages.
const ReplySubject = "intake-reply"

type BotReply struct {
	Channel string
	ID      string
	Text    string
}

func Reply(ctx context.Context, nc *nats.Conn, c Command, text string) error {
	data, err := json.Marshal(BotReply{c.Channel, c.ID, fmt.Sprintf("@%s %s", c.User, text)})
	if err != nil {
		return err
	}
	response, err := nc.RequestWithContext(ctx, ReplySubject, data)
	if err != nil {
		return err
	}
	if string(response.Data) != "ok" {
		return errors.New("chat reply failed")
	}
	return nil
}
