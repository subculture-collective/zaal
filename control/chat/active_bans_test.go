package chat_test

import (
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/chat"
)

func TestActiveBans(t *testing.T) {
	ctx := t.Context()
	stack := startStack(ctx, t, unlimited)
	js, err := jetstream.New(stack.nc)
	if err != nil {
		t.Fatal(err)
	}
	const room = "chat:alice.hang"
	mod := join(ctx, t, stack.gateways[0], moderator("mod"), room)
	bob := join(ctx, t, stack.gateways[1], viewer("bob"), room)
	check := func(n int) string {
		t.Helper()
		bans, err := chat.ActiveBans(ctx, js, bob.id, time.Now().Add(-time.Hour))
		if err != nil || len(bans) != n {
			t.Fatal(bans, err)
		}
		if n == 0 {
			return ""
		}
		if bans[0].Channel != room || bans[0].ModeratorID != mod.id || bans[0].Source == "" {
			t.Fatal(bans)
		}
		return bans[0].Source
	}
	for _, kind := range []string{"note", "report", "flag", "timeout", "warn", "delete", "appeal"} {
		if err := chat.AuditWriter(js)(ctx, chat.Action{Event: chat.Event{UserID: bob.id, Type: kind, Channel: room}, Note: "private"}); err != nil {
			t.Fatal(err)
		}
	}
	check(0)
	args := map[string]any{"user_id": bob.id}
	mod.rpc(ctx, t, "chat:ban", args, nil)
	original := check(1)
	mod.rpc(ctx, t, "chat:ban", args, nil)
	if check(1) == original {
		t.Fatal("replacement inherited decision")
	}
	mod.rpc(ctx, t, "chat:unban", args, nil)
	check(0)
	for _, decision := range []string{"shorten", "unban"} {
		mod.rpc(ctx, t, "chat:ban", args, nil)
		check(1)
		bob.rpc(ctx, t, "chat:appeal", map[string]any{"action": "submit", "text": "review"}, nil)
		var inbox []struct{ ID uint64 }
		mod.rpc(ctx, t, "chat:appeals", nil, &inbox)
		if len(inbox) != 1 {
			t.Fatal(inbox)
		}
		mod.rpc(ctx, t, "chat:appeals", map[string]any{"user_id": bob.id, "action": decision, "text": "private reply", "appeal_id": inbox[0].ID, "seconds": 60}, nil)
		check(0)
	}
}
