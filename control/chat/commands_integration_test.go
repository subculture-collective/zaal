package chat_test

import (
	"context"

	"github.com/subculture-collective/zaal/control/chat"
	"testing"
	"time"
)

func TestChannelCommands(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	s := startStack(ctx, t, chat.Config{})
	const ch = "chat:alice.hang"
	owner := join(ctx, t, s.gateways[0], account{"Alice", "streamer"}, ch)
	fan := join(ctx, t, s.gateways[0], viewer("bob"), ch)
	update := map[string]any{"commands": map[string]string{"prefix": "?", "lines": "hi ?hi $(user)"}}
	fan.refused(ctx, t, "chat:commands", update, 403, "owner")
	owner.refused(ctx, t, "chat:commands", map[string]any{"channel": "chat:bob.hang"}, 403, "owner")
	owner.rpc(ctx, t, "chat:commands", update, nil)
	other := join(ctx, t, s.gateways[0], viewer("pat"), "chat:bob.hang")
	other.send(ctx, t, "?hi")
	if len(other.history(ctx, t).Messages) != 1 {
		t.Fatal("cross-channel reply")
	}
	fan.send(ctx, t, "!hi")
	fan.send(ctx, t, "?hi")
	got := fan.history(ctx, t).Messages
	if len(got) != 3 || got[2].Text != "?hi bob" || got[2].RuleID != "command-hi" || got[2].User != "zaal" {
		t.Fatalf("unexpected history: %+v", got)
	}
}
