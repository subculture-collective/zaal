package chat_test

import (
	"slices"
	"testing"
	"time"
)

func TestChannelTools(t *testing.T) {
	ctx := t.Context()
	stack := startStack(ctx, t, unlimited)
	alice := join(ctx, t, stack.gateways[0], viewer("Alice"), "chat:alice.hang")
	bob := join(ctx, t, stack.gateways[1], moderator("bob"), "chat:alice.hang")
	request := func(action string) map[string]any {
		return map[string]any{"tool": map[string]any{"action": action, "name": "wins", "text": "great game", "seconds": 1, "minimum": 1}}
	}
	for _, action := range []string{"counter", "increment", "quote", "timer"} {
		if err := bob.call(ctx, t, "chat:tools", request(action), nil); err == nil {
			t.Fatalf("moderator allowed %s", action)
		}
		alice.rpc(ctx, t, "chat:tools", request(action), nil)
	}
	stack.restart()
	var saved struct {
		Counters map[string]int
		Quotes   map[string]string
		Timers   map[string]struct{ Activity int }
	}
	alice.rpc(ctx, t, "chat:tools", request("postQuote"), nil)
	alice.rpc(ctx, t, "chat:tools", request("list"), &saved)
	if saved.Counters["wins"] != 1 || saved.Quotes["wins"] != "great game" || len(saved.Timers) != 1 || saved.Timers["wins"].Activity != 0 {
		t.Fatalf("stored tools after bot post: %+v", saved)
	}
	messages := alice.history(ctx, t).Messages
	if len(messages) != 1 || messages[0].User != "zaal" || !slices.Contains(messages[0].Badges, "bot") {
		t.Fatalf("unexpected history %+v", messages)
	}
	other := join(ctx, t, stack.gateways[1], viewer("carol"), "chat:carol.hang")
	if err := other.call(ctx, t, "chat:tools", request("postQuote"), nil); err == nil {
		t.Fatal("shared quote across channels")
	}
}

func TestOneOffInQuietRoom(t *testing.T) {
	ctx := t.Context()
	stack := startStack(ctx, t, unlimited)
	alice := join(ctx, t, stack.gateways[0], viewer("alice"), "chat:alice.hang")
	due := time.Now().UTC().Truncate(time.Minute).Add(time.Hour)
	alice.rpc(ctx, t, "chat:tools", map[string]any{"tool": map[string]string{"action": "once", "zone": "UTC", "local": due.Format("2006-01-02T15:04"), "name": "news", "text": "hello"}}, nil)
	for i, now := range []time.Time{due.Add(-time.Second), due, due.Add(time.Hour)} {
		if err := stack.service.RunDueTimers(ctx, now); err != nil {
			t.Fatal(err)
		}
		msgs := alice.history(ctx, t).Messages
		if len(msgs) != min(i, 1) || i > 0 && (msgs[0].Text != "hello" || msgs[0].User != "zaal") {
			t.Fatalf("tick %d: %+v", i, msgs)
		}
	}
}
