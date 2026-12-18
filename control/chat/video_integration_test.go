package chat_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func TestVideoCooldown(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	s := startStack(ctx, t, unlimited)
	// Independent queue subscribers race on the same channel.
	for range 2 {
		if err := s.service.ServeReplies(s.nc); err != nil {
			t.Fatal(err)
		}
	}
	js, err := jetstream.New(s.nc)
	if err != nil {
		t.Fatal(err)
	}
	kv, err := js.KeyValue(ctx, "CHAT_VIDEO")
	if err != nil {
		t.Fatal(err)
	}
	status, err := kv.Status(ctx)
	if err != nil || status.TTL() != 15*time.Second {
		t.Fatalf("cooldown: %v %v", status, err)
	}

	reader := join(ctx, t, s.gateways[0], viewer("alice"), "chat:demo.hang")
	post := func(channel, id string) error {
		return intake.Announce(ctx, s.nc, intake.BotReply{Channel: channel, ID: id, NowPlaying: true, Text: "Story https://example.com"})
	}
	results := make(chan error, 12)
	for i := range cap(results) {
		go func() { results <- post("demo", fmt.Sprintf("video-%d", i)) }()
	}
	var accepted int
	for range cap(results) {
		if err := <-results; err == nil {
			accepted++
		} else if !errors.Is(err, intake.ErrVideoCooldown) {
			t.Fatal(err)
		}
	}
	if got := reader.history(ctx, t).Messages; accepted != 1 || len(got) != 1 || got[0].User != "zaal" || got[0].Text != "Story https://example.com" {
		t.Fatalf("accepted %d, history %+v", accepted, got)
	}
	// A different channel can post immediately and its link rule still applies.
	mod := join(ctx, t, s.gateways[1], moderator("mod"), "chat:other.hang")
	mod.rpc(ctx, t, "chat:links", map[string]any{"hold": true}, nil)
	if err := post("other", "other-channel"); err != nil {
		t.Fatal(err)
	}
	var queue chat.Review
	mod.rpc(ctx, t, "chat:pending", nil, &queue)
	if len(queue.Messages) != 1 || queue.Messages[0].User != "zaal" || len(mod.history(ctx, t).Messages) != 0 {
		t.Fatal("bot link did not wait for moderation")
	}
	if err := intake.Reply(ctx, s.nc, intake.Command{Channel: "demo", ID: "points", User: "alice"}, "points"); err != nil {
		t.Fatal(err)
	}
}
