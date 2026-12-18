package chat_test

import (
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/chat"
)

func TestActivityDuringBan(t *testing.T) {
	ctx := t.Context()
	stack := startStack(ctx, t, unlimited)
	js, err := jetstream.New(stack.nc)
	if err != nil {
		t.Fatal(err)
	}
	const channel = "chat:alice.hang"
	mod := join(ctx, t, stack.gateways[0], moderator("staff"), channel)
	original := join(ctx, t, stack.gateways[1], viewer("original"), channel)
	candidate := join(ctx, t, stack.gateways[1], viewer("original2"), channel)
	candidate.send(ctx, t, "before")
	mod.rpc(ctx, t, "chat:ban", map[string]any{"user_id": original.id}, nil)
	check := func(want int) {
		t.Helper()
		items, err := chat.ActivityDuringBan(ctx, js, original.id, candidate.id, candidate.name, time.Now().Add(-time.Minute), time.Now().Add(time.Second))
		if err != nil || len(items) != want {
			t.Fatalf("got %d activities, want %d: %v", len(items), want, err)
		}
	}
	check(0)
	time.Sleep(2 * time.Millisecond)
	msg := candidate.send(ctx, t, "after")
	check(1)
	mod.rpc(ctx, t, "chat:delete", map[string]any{"id": msg.ID}, nil)
	check(0)
	candidate.send(ctx, t, "second")
	original.rpc(ctx, t, "chat:appeal", map[string]any{"action": "submit", "text": "review"}, nil)
	var cases []struct{ ID uint64 }
	mod.rpc(ctx, t, "chat:appeals", nil, &cases)
	if len(cases) != 1 {
		t.Fatal("expected one appeal")
	}
	check(1)
	mod.rpc(ctx, t, "chat:appeals", map[string]any{"user_id": original.id, "appeal_id": cases[0].ID, "action": "unban", "text": "welcome back"}, nil)
	check(0)
}
