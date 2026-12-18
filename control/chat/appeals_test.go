package chat_test

import (
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/chat"
	"testing"
	"time"
)

func TestBanAppeals(t *testing.T) {
	ctx := t.Context()
	stack := startStack(ctx, t, unlimited)
	const ch = "chat:alice.hang"
	mod := join(ctx, t, stack.gateways[0], moderator("mod"), ch)
	bob := join(ctx, t, stack.gateways[1], viewer("bob"), ch)
	args := map[string]any{"user_id": bob.id}
	submit := map[string]any{"action": "submit", "text": "please review"}
	bob.refused(ctx, t, "chat:appeal", submit, 403, "banned")
	bob.refused(ctx, t, "chat:appeals", nil, 403, "moderator")
	bob.send(ctx, t, "before")
	for _, decision := range []string{"keep", "shorten", "unban"} {
		mod.rpc(ctx, t, "chat:ban", args, nil)
		bob.rpc(ctx, t, "chat:appeal", submit, nil)
		bob.refused(ctx, t, "chat:appeal", submit, 429, "30 days")
		var inbox []struct {
			ID      uint64
			Entry   chat.Action
			History chat.UserHistory
			Text    string
		}
		mod.rpc(ctx, t, "chat:appeals", nil, &inbox)
		if len(inbox) != 1 || inbox[0].Entry.Type != "ban" || inbox[0].Text != "please review" || len(inbox[0].History.Messages) != 1 {
			t.Fatal(inbox)
		}
		decide := map[string]any{"user_id": bob.id, "action": decision, "text": "private answer", "appeal_id": inbox[0].ID, "seconds": 60}
		bob.refused(ctx, t, "chat:appeals", decide, 403, "moderator")
		mod.rpc(ctx, t, "chat:appeals", decide, nil)
		mod.refused(ctx, t, "chat:appeals", decide, 409, "changed")
		var status struct {
			Cases []struct{ Reply, Decision string }
		}
		bob.rpc(ctx, t, "chat:appeal", nil, &status)
		last := status.Cases[len(status.Cases)-1]
		if last.Decision != decision || last.Reply != "private answer" {
			t.Fatal(status)
		}
		var h chat.UserHistory
		mod.rpc(ctx, t, "chat:user", args, &h)
		if h.Actions[0].Type != "appeal" || h.Actions[0].RuleID != decision || h.Actions[0].Note != "" {
			t.Fatal(h.Actions)
		}
		switch decision {
		case "keep":
			bob.refused(ctx, t, "chat:appeal", submit, 429, "30 days")
			bob.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 425, "banned")
		case "shorten":
			bob.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 426, "timed out")
		case "unban":
			bob.send(ctx, t, "returned")
		}
	}
	js, err := jetstream.New(stack.nc)
	if err != nil {
		t.Fatal(err)
	}
	stream, err := js.Stream(ctx, "CHAT_APPEALS")
	if err != nil {
		t.Fatal(err)
	}
	msg, err := stream.GetLastMsgForSubject(ctx, "chatappeal.>")
	if err != nil {
		t.Fatal(err)
	}
	if got := msg.Header.Get("Nats-TTL"); got != (180 * 24 * time.Hour).String() {
		t.Fatalf("closed TTL %q", got)
	}
}
