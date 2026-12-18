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

var ErrVideoCooldown = errors.New("now-playing link on cooldown")

type BotReply struct {
	NowPlaying     bool
	Channel        string
	ID             string
	Text           string
	RetryRateLimit bool
}

func Reply(ctx context.Context, nc *nats.Conn, c Command, text string) error {
	return Announce(ctx, nc, BotReply{Channel: c.Channel, ID: c.ID, Text: fmt.Sprintf("@%s %s", c.User, text)})
}

// Announce posts a room-wide message through the same moderated Zaal sender.
func Announce(ctx context.Context, nc *nats.Conn, reply BotReply) error {
	data, err := json.Marshal(reply)
	if err != nil {
		return err
	}
	response, err := nc.RequestWithContext(ctx, ReplySubject, data)
	if err != nil {
		return err
	}
	if string(response.Data) == "cooldown" {
		return ErrVideoCooldown
	}
	if string(response.Data) != "ok" {
		return errors.New("chat reply failed")
	}
	return nil
}
