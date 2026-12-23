package chat_test

import (
	"context"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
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

// TestWarningIsPushed warns a viewer with tabs on two gateways, so that they need not ask.
func TestWarningIsPushed(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	stack := startStack(ctx, t, unlimited)
	room := "chat:example.hang"
	alice := join(ctx, t, stack.gateways[0], viewer("alice"), room)
	aliceElsewhere := join(ctx, t, stack.gateways[1], viewer("alice"), room)
	bob := join(ctx, t, stack.gateways[0], viewer("bob"), room)
	anyone := join(ctx, t, stack.gateways[1], guest(), room)
	mod := join(ctx, t, stack.gateways[1], moderator("mod"), room)

	// Both of alice's tabs hear of it, and of nothing but that something changed.
	pushed := func() {
		t.Helper()
		for _, tab := range []*member{alice, aliceElsewhere} {
			select {
			case push := <-tab.pushes:
				if want := `{"channel":"chat:example.hang","type":"warning"}`; string(push.Data) != want {
					t.Errorf("pushed %s, want %s", push.Data, want)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("a tab of the warned viewer heard nothing")
			}
		}
	}
	mod.rpc(ctx, t, "chat:warn", map[string]any{"user_id": alice.id, "reason": "no spoilers"}, nil)
	pushed()
	var w chat.Warning
	aliceElsewhere.rpc(ctx, t, "chat:warning", nil, &w)
	if w.ID == "" {
		t.Fatal("no warning to read after the push")
	}
	alice.rpc(ctx, t, "chat:ack", map[string]any{"id": w.ID}, nil)
	pushed()

	// Nobody else heard a thing, on their own account or on the channel, and nobody can ask to.
	// A message sent now reaches them after anything published before it.
	bob.send(ctx, t, "after")
	for _, other := range []*member{bob, anyone, mod} {
		if got := other.next(ctx, t).msg.Text; got != "after" {
			t.Errorf("%s got %q", other.name, got)
		}
		if len(other.pushes) != 0 {
			t.Errorf("%s was pushed %s", other.name, (<-other.pushes).Data)
		}
		if len(other.events) != 0 {
			t.Errorf("%s saw %+v on the channel", other.name, <-other.events)
		}
		for _, channel := range []string{"personal:#" + alice.id, "personal:#" + other.id + "," + alice.id} {
			if err := subscribe(ctx, t, other.client, channel, nil); err == nil {
				t.Errorf("%s subscribed to %s", other.name, channel)
			}
		}
	}
}

// TestWarningShowsOnJoining warns a viewer who is away: the history they read on coming back
// carries it, so that they need not ask.
func TestWarningShowsOnJoining(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	stack := startStack(ctx, t, unlimited)
	room := "chat:example.hang"
	alice := join(ctx, t, stack.gateways[0], viewer("alice"), room)
	if got := alice.history(ctx, t).Room.Warning; got != nil {
		t.Fatalf("warned before any warning: %+v", got)
	}
	alice.client.Close()
	mod := join(ctx, t, stack.gateways[1], moderator("mod"), room)
	mod.rpc(ctx, t, "chat:warn", map[string]any{"user_id": alice.id, "reason": "no spoilers"}, nil)

	back := join(ctx, t, stack.gateways[1], viewer("alice"), room)
	got := back.history(ctx, t).Room.Warning
	if got == nil || got.ID == "" || got.Reason != "no spoilers" {
		t.Fatalf("history on coming back carries %+v", got)
	}
	for _, other := range []account{viewer("bob"), guest(), moderator("mod")} {
		if w := join(ctx, t, stack.gateways[0], other, room).history(ctx, t).Room.Warning; w != nil {
			t.Errorf("%s was told of the warning %+v", other.name, w)
		}
	}
	if w := join(ctx, t, stack.gateways[0], viewer("alice"), "chat:elsewhere").history(ctx, t).Room.Warning; w != nil {
		t.Errorf("another channel carries %+v", w)
	}
	back.rpc(ctx, t, "chat:ack", map[string]any{"id": got.ID}, nil)
	if w := back.history(ctx, t).Room.Warning; w != nil {
		t.Errorf("still warned after acknowledging: %+v", w)
	}
}
