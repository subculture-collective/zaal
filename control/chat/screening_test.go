package chat_test

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
)

func TestChannelScreening(t *testing.T) {
	ctx := t.Context()
	gateways := startStack(ctx, t, unlimited).gateways
	const channel = "chat:alice.hang"
	owner := join(ctx, t, gateways[0], account{"Alice", "streamer"}, channel)
	viewer1 := join(ctx, t, gateways[1], viewer("bob"), channel)
	mod := join(ctx, t, gateways[0], account{"boss", "admin"}, channel)
	rules := map[string]any{"terms": []string{"spam here"}, "blocked": "hold", "links": "delete", "capitals": "timeout"}
	owner.refused(ctx, t, "chat:screening", map[string]any{"channel": "chat:bob.hang", "rules": rules}, 403, "owner")
	viewer1.refused(ctx, t, "chat:screening", nil, 403, "owner")
	owner.refused(ctx, t, "chat:screening", map[string]any{"rules": map[string]string{"links": "ban"}}, 400, "invalid")
	owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": rules}, nil)
	if !viewer1.send(ctx, t, "SPAM, HERE https://example.org").Pending {
		t.Fatal("term did not win")
	}
	var queue chat.Review
	mod.rpc(ctx, t, "chat:pending", nil, &queue)
	if len(queue.Messages) != 1 || queue.Messages[0].Reason != "blocked term" {
		t.Fatalf("queue %+v", queue)
	}
	for _, tc := range []struct{ text, action string }{{"HTTPS://EXAMPLE.ORG", "delete"}, {"ABCDEFGHij", "timeout"}} {
		viewer1.refused(ctx, t, "chat:send", map[string]any{"text": tc.text}, 430, "channel rules")
		event := mod.nextEvent(ctx, t)
		if event.Type != tc.action || event.UserID != viewer1.id || (tc.action == "delete" && event.ID == "") {
			t.Fatalf("event %+v", event)
		}
	}
	viewer1.refused(ctx, t, "chat:send", map[string]any{"text": "spam here"}, 426, "timed out")
	if len(mod.history(ctx, t).Messages) != 0 {
		t.Fatal("screened message in history")
	}
	var audit struct{ Actions []chat.Action }
	mod.rpc(ctx, t, "chat:audit", nil, &audit)
	if len(audit.Actions) != 3 || audit.Actions[0].Type != "timeout" || audit.Actions[1].Type != "delete" || audit.Actions[2].Type != "screening" {
		t.Fatalf("audit %+v", audit)
	}
	other := join(ctx, t, gateways[1], viewer("bob"), "chat:other.hang")
	if other.send(ctx, t, "SPAM HERE https://example.org").Pending {
		t.Fatal("rules crossed channels")
	}
	select {
	case <-mod.inbox:
		t.Fatal("screened message reached viewers")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestPermittedTermLimits(t *testing.T) {
	ctx := t.Context()
	gateways := startStack(ctx, t, unlimited).gateways
	owner := join(ctx, t, gateways[0], account{"alice", "streamer"}, "chat:alice.hang")
	refused := func(permitted []string, reason string) {
		t.Helper()
		owner.refused(ctx, t, "chat:screening", map[string]any{"rules": map[string]any{"permitted": permitted}}, 400, reason)
	}
	refused(make([]string, 501), "at most 500")
	refused([]string{strings.Repeat("a", 101)}, "100 bytes")
	refused([]string{"!!!"}, "letter or digit")
	// Both lists full still fit in one request.
	full := func(n, size int) []string { return slices.Repeat([]string{strings.Repeat("a", size)}, n) }
	owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": map[string]any{"terms": full(50, 128), "permitted": full(500, 100)}}, nil)
	var saved struct{ Permitted []string }
	owner.rpc(ctx, t, "chat:screening", nil, &saved)
	if len(saved.Permitted) != 500 {
		t.Fatalf("saved %d permitted terms", len(saved.Permitted))
	}
}

func TestScreeningSample(t *testing.T) {
	ctx := t.Context()
	gateways := startStack(ctx, t, unlimited).gateways
	const channel = "chat:alice.hang"
	owner := join(ctx, t, gateways[0], account{"alice", "streamer"}, channel)
	bob := join(ctx, t, gateways[1], viewer("bob"), channel)
	limit := func(action string) map[string]any { return map[string]any{"max": 1, "action": action} }
	rules := map[string]any{
		"terms": []string{"sale"}, "blocked": "hold", "links": "delete", "capitals": "log",
		"mentions": limit("timeout"), "rate": limit("timeout"), "repeats": limit("timeout"),
	}
	owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": rules}, nil)
	type result struct {
		Action, Rule string
		Logged       []string
	}
	for _, tc := range []struct {
		text string
		want result
	}{
		{"hello", result{}},
		{"hello", result{}}, // neither the rate nor the repeat limit counts a test
		{"SALE EXAMPLE.ORG", result{"hold", "blocked term", []string{"capitals"}}},
		{"see example.org", result{Action: "delete", Rule: "link"}},
		{"@a @b sale", result{Action: "timeout", Rule: "too many mentions"}},
	} {
		var got result
		owner.rpc(ctx, t, "chat:screentest", map[string]any{"text": tc.text}, &got)
		if got.Action != tc.want.Action || got.Rule != tc.want.Rule || !slices.Equal(got.Logged, tc.want.Logged) {
			t.Errorf("test %q = %+v, want %+v", tc.text, got, tc.want)
		}
	}
	bob.refused(ctx, t, "chat:screentest", map[string]any{"text": "sale"}, 403, "owner")
	owner.refused(ctx, t, "chat:screentest", map[string]any{"channel": "chat:bob.hang", "text": "sale"}, 403, "owner")
	owner.refused(ctx, t, "chat:screentest", map[string]any{"text": " "}, 400, "invalid text")
	var hits []struct{ Rule string }
	owner.rpc(ctx, t, "chat:catches", nil, &hits)
	var queue chat.Review
	mod := join(ctx, t, gateways[0], account{"boss", "admin"}, channel)
	mod.rpc(ctx, t, "chat:pending", nil, &queue)
	var audit struct{ Actions []chat.Action }
	mod.rpc(ctx, t, "chat:audit", nil, &audit)
	// The only entry is the rules being saved.
	if len(mod.history(ctx, t).Messages) != 0 || len(queue.Messages) != 0 || len(hits) != 0 ||
		len(audit.Actions) != 1 || audit.Actions[0].Type != "screening" {
		t.Fatalf("a test left a trace: %+v %+v %+v", queue, hits, audit)
	}
}

func TestSpamLimits(t *testing.T) {
	ctx := t.Context()
	gateways := startStack(ctx, t, unlimited).gateways
	const channel = "chat:alice.hang"
	owner := join(ctx, t, gateways[0], account{"alice", "streamer"}, channel)
	bob := join(ctx, t, gateways[1], viewer("bob"), channel)
	mod := join(ctx, t, gateways[0], moderator("mod"), channel)
	set := func(key, action string) {
		owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": map[string]any{key: map[string]any{"max": 1, "action": action}}}, nil)
	}
	set("mentions", "hold")
	if !bob.send(ctx, t, "@a @b").Pending || mod.send(ctx, t, "@a @b").Pending || owner.send(ctx, t, "@a @b").Pending {
		t.Fatal("mention limit or exemption")
	}
	set("repeats", "delete")
	bob.send(ctx, t, "again")
	bob.refused(ctx, t, "chat:send", map[string]any{"text": "again"}, 430, "blocked")
	set("rate", "log")
	bob.send(ctx, t, "logged")
	set("rate", "timeout")
	bob.refused(ctx, t, "chat:send", map[string]any{"text": "last"}, 430, "blocked")
	bob.refused(ctx, t, "chat:send", map[string]any{"text": "more"}, 426, "timed out")
	var h chat.UserHistory
	mod.rpc(ctx, t, "chat:user", map[string]any{"user_id": bob.id}, &h)
	if len(h.Actions) != 4 || h.Actions[0].Type != "timeout" || h.Actions[1].Type != "log" || h.Actions[2].Type != "delete" || h.Actions[3].Type != "hold" {
		t.Fatal(h.Actions)
	}
}

func TestLogOnlyOverlap(t *testing.T) {
	ctx := t.Context()
	gateways := startStack(ctx, t, unlimited).gateways
	const channel = "chat:alice.hang"
	owner := join(ctx, t, gateways[0], account{"alice", "streamer"}, channel)
	bob := join(ctx, t, gateways[1], viewer("bob"), channel)
	limit := map[string]any{"max": 1, "action": "log"}
	rules := map[string]any{"terms": []string{"sale"}, "blocked": "log", "links": "log", "capitals": "log", "rate": limit, "mentions": limit, "repeats": limit}
	save := func() { owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": rules}, nil) }
	save()
	const text = "SALE EXAMPLE.ORG @A @B"
	bob.send(ctx, t, text)
	if bob.send(ctx, t, text).Pending || len(owner.history(ctx, t).Messages) != 2 {
		t.Fatal("log-only changed delivery")
	}
	bob.refused(ctx, t, "chat:catches", nil, 403, "owner")
	owner.refused(ctx, t, "chat:catches", map[string]any{"channel": "chat:bob.hang"}, 403, "owner")
	var hits []struct{ Rule, Text string }
	owner.rpc(ctx, t, "chat:catches", nil, &hits)
	seen := map[string]bool{}
	for _, hit := range hits {
		if hit.Text != text {
			t.Fatal(hit)
		}
		seen[hit.Rule] = true
	}
	if len(hits) != 10 || len(seen) != 6 {
		t.Fatal(hits)
	}
	rules["repeats"] = map[string]any{"max": 1, "action": "hold"}
	save()
	if !bob.send(ctx, t, text).Pending {
		t.Fatal("rate log masked repeat hold")
	}
	rules["links"] = "delete"
	delete(rules, "repeats")
	save()
	bob.refused(ctx, t, "chat:send", map[string]any{"text": text}, 430, "blocked")
}
