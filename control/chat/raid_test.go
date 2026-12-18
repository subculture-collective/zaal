package chat_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func TestRaidMode(t *testing.T) {
	ctx := t.Context()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Action, Actor string }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		count := 1
		if req.Actor == "user-bob" {
			count = 2
		}
		created := time.Now().Add(-48 * time.Hour)
		if req.Actor == "user-bob" {
			created = time.Now()
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"createdMS": created.UnixMilli(), "arrivals": count, "allowed": req.Actor == "user-alice"})
	}))
	defer server.Close()
	cfg := unlimited
	cfg.Builtin = func(string, string) string { return "" }
	cfg.Control = chat.NewFollowClient(server.URL)
	cfg.Follows = &fakeFollows{when: map[string]time.Time{}}
	stack := startStack(ctx, t, cfg)
	const room = "chat:alice.hang"
	owner := join(ctx, t, stack.gateways[0], account{"alice", "streamer"}, room)
	mod := join(ctx, t, stack.gateways[1], moderator("helper"), room)
	alice := join(ctx, t, stack.gateways[0], viewer("reader"), room)
	bob := join(ctx, t, stack.gateways[1], viewer("bob"), room)
	boss := join(ctx, t, stack.gateways[1], admin("boss"), room)
	bob.refused(ctx, t, "chat:raidmode", map[string]any{"on": true}, 403, "moderators")
	mod.rpc(ctx, t, "chat:slow", map[string]any{"seconds": 4}, nil)
	owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": map[string]int{"raid_threshold": 1, "raid_seconds": 3}}, nil)
	alice.send(ctx, t, "first")
	bob.refused(ctx, t, "chat:send", map[string]any{"text": "hello"}, 403, "day-old")
	if got := alice.history(ctx, t).Room; !got.FollowersOnly || got.SlowSeconds != 10 {
		t.Fatal(got)
	}
	alice.refused(ctx, t, "chat:send", map[string]any{"text": "more"}, 427, "follow")
	// Clip commands must pass both restrictions before reaching controld.
	clip := map[string]any{"text": "!clip https://clips.twitch.tv/SomeClip"}
	bob.refused(ctx, t, "chat:send", clip, 403, "day-old")
	alice.refused(ctx, t, "chat:send", clip, 427, "follow")
	js, err := jetstream.New(stack.nc)
	if err != nil {
		t.Fatal(err)
	}
	stream, err := js.Stream(ctx, intake.Stream)
	if err != nil {
		t.Fatal(err)
	}
	if info, err := stream.Info(ctx); err != nil || info.State.Msgs != 0 {
		t.Fatalf("refused clips reached intake: %+v %v", info, err)
	}
	mod.rpc(ctx, t, "chat:slow", map[string]any{"seconds": 20}, nil)
	stack.restart()
	deadline := time.Now().Add(10 * time.Second)
	var audit chat.AuditLog
	for {
		boss.rpc(ctx, t, "chat:audit", nil, &audit)
		if len(audit.Actions) > 0 && audit.Actions[0].Type == "raidmode" && audit.Actions[0].UntilMS == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("raid did not end: %+v", audit.Actions)
		}
		time.Sleep(100 * time.Millisecond)
	}
	if got := alice.history(ctx, t).Room; got.FollowersOnly || got.SlowSeconds != 20 {
		t.Fatal(got)
	}
	mod.rpc(ctx, t, "chat:followers", map[string]any{"on": true, "seconds": 60}, nil)
	mod.rpc(ctx, t, "chat:raidmode", map[string]any{"on": true}, nil)
	mod.rpc(ctx, t, "chat:raidmode", map[string]any{"on": false}, nil)
	if got := alice.history(ctx, t).Room; !got.FollowersOnly || got.FollowersSeconds != 60 || got.SlowSeconds != 20 {
		t.Fatal(got)
	}
	boss.rpc(ctx, t, "chat:audit", nil, &audit)
	if audit.Actions[0].Type != "raidmode" || audit.Actions[1].UntilMS == 0 || audit.Actions[1].ModeratorID != mod.id {
		t.Fatal(audit.Actions)
	}
}
