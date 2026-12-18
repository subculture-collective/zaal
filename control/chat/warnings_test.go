package chat_test

import (
	"github.com/subculture-collective/zaal/control/chat"
	"testing"
)

func TestPrivateWarning(t *testing.T) {
	ctx := t.Context()
	stack := startStack(ctx, t, unlimited)
	room := "chat:example.hang"
	alice := join(ctx, t, stack.gateways[0], viewer("alice"), room)
	bob := join(ctx, t, stack.gateways[0], viewer("bob"), room)
	mod := join(ctx, t, stack.gateways[1], moderator("mod"), room)
	args := map[string]any{"user_id": alice.id, "reason": "no spoilers"}
	bob.refused(ctx, t, "chat:warn", args, 403, "moderators")
	mod.rpc(ctx, t, "chat:warn", args, nil)
	var w chat.Warning
	bob.rpc(ctx, t, "chat:warning", args, &w)
	if w.ID != "" || w.Reason != "" {
		t.Fatal("warning leaked")
	}
	alice.rpc(ctx, t, "chat:warning", nil, &w)
	if w.Reason != "no spoilers" || w.ID == "" {
		t.Fatal("missing warning")
	}
	alice.refused(ctx, t, "chat:ack", map[string]any{"id": "old"}, 400, "changed")
	alice.refused(ctx, t, "chat:send", map[string]any{"text": "blocked"}, 431, "acknowledge")
	alice.rpc(ctx, t, "chat:send", map[string]any{"channel": "chat:elsewhere", "text": "fine"}, nil)
	alice.rpc(ctx, t, "chat:ack", map[string]any{"id": w.ID}, nil)
	alice.send(ctx, t, "ok")
	var h chat.UserHistory
	mod.rpc(ctx, t, "chat:user", args, &h)
	if len(h.Actions) != 2 || h.Actions[0].Type != "ack" || h.Actions[1].Type != "warn" || h.Actions[1].ID != w.ID {
		t.Fatal(h.Actions)
	}
}
