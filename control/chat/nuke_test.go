package chat_test

import (
	"github.com/subculture-collective/zaal/control/chat"
	"testing"
)

func TestNuke(t *testing.T) {
	ctx := t.Context()
	g := startStack(ctx, t, unlimited).gateways
	const channel = "chat:alice.hang"
	mod := join(ctx, t, g[0], moderator("mod"), channel)
	other := join(ctx, t, g[1], account{"boss", "admin"}, channel)
	v := join(ctx, t, g[1], viewer("bob"), channel)
	first := v.send(ctx, t, "BUY now")
	args := map[string]any{"phrase": "buy"}
	v.refused(ctx, t, "chat:nuke_preview", args, 403, "moderators")
	var p struct {
		Preview  string
		Messages []chat.Message
	}
	mod.rpc(ctx, t, "chat:nuke_preview", args, &p)
	if len(p.Messages) != 1 || p.Messages[0].ID != first.ID || len(mod.history(ctx, t).Messages) != 1 {
		t.Fatal("preview mismatch")
	}
	next := v.send(ctx, t, "buy later")
	confirm := map[string]any{"preview": p.Preview}
	other.refused(ctx, t, "chat:nuke_confirm", confirm, 400, "invalid")
	mod.refused(ctx, t, "chat:nuke_confirm", map[string]any{"preview": p.Preview, "channel": "chat:bob.hang"}, 400, "invalid")
	mod.rpc(ctx, t, "chat:nuke_confirm", confirm, nil)
	mod.refused(ctx, t, "chat:nuke_confirm", confirm, 400, "invalid")
	if h := mod.history(ctx, t); len(h.Messages) != 1 || h.Messages[0].ID != next.ID {
		t.Fatal("wrong deletion set")
	}
	var log chat.AuditLog
	other.rpc(ctx, t, "chat:audit", nil, &log)
	if a := log.Actions[0]; a.Type != "nuke" || a.ModeratorID != mod.id || a.Phrase != "buy" || a.WindowSeconds != 300 || a.Affected != 1 || a.Users != 1 {
		t.Fatalf("audit %+v", a)
	}
}
