package chat_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
)

// A VIP gets a badge and passes slow mode, link holding and followers-only chat,
// and may do nothing a viewer may not.
func TestVIPs(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	// controld, knowing vera as a VIP of alice's channel and alice as its owner.
	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var asked struct{ Channel, Actor, Action, Name string }
		_ = json.NewDecoder(r.Body).Decode(&asked)
		reply := map[string]any{}
		switch asked.Action {
		case "check":
			reply["vip"] = asked.Channel == "alice" && asked.Actor == "user-vera"
		case "vips", "vip", "unvip":
			if asked.Actor != "user-alice" {
				w.WriteHeader(http.StatusForbidden)
				reply["error"] = "channel owner required"
				break
			}
			reply = map[string]any{"names": []string{"vera"}, "id": "user-vera", "name": "vera"}
		}
		_ = json.NewEncoder(w).Encode(reply)
	}))
	defer control.Close()
	cfg := unlimited
	cfg.Control = chat.NewFollowClient(control.URL)
	cfg.Follows = &fakeFollows{when: map[string]time.Time{}}
	s := startStack(ctx, t, cfg)
	const channel = "chat:alice.hang"
	mod := join(ctx, t, s.gateways[0], moderator("mod"), channel)
	alice := join(ctx, t, s.gateways[1], account{"alice", "streamer"}, channel)
	vera := join(ctx, t, s.gateways[0], viewer("vera"), channel)
	bob := join(ctx, t, s.gateways[1], viewer("bob"), channel)
	other := join(ctx, t, s.gateways[1], viewer("vera"), "chat:bob.hang")

	mod.rpc(ctx, t, "chat:slow", map[string]any{"seconds": 600}, nil)
	mod.rpc(ctx, t, "chat:links", map[string]any{"hold": true}, nil)
	mod.rpc(ctx, t, "chat:followers", map[string]any{"on": true, "seconds": 0}, nil)

	bob.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 427, "follow the channel")
	for _, text := range []string{"hello", "see https://example.org", "again"} {
		sent := vera.send(ctx, t, text)
		if sent.Pending || !slices.Equal(sent.Badges, []string{"vip"}) {
			t.Fatalf("%q: pending %v, badges %v", text, sent.Pending, sent.Badges)
		}
	}
	if room := vera.history(ctx, t).Room; !room.VIP || room.Moderator || !room.Following || room.SlowWaitMS != 0 {
		t.Fatalf("a VIP's room = %+v", room)
	}
	if room := bob.history(ctx, t).Room; room.VIP || room.Following {
		t.Fatalf("a viewer's room = %+v", room)
	}
	// The role is of one channel, and carries no moderation.
	if room := other.history(ctx, t).Room; room.VIP {
		t.Fatal("a VIP in another channel")
	}
	for method, fields := range map[string]map[string]any{
		"chat:slow":    {"seconds": 0},
		"chat:clear":   {},
		"chat:pending": {},
		"chat:ban":     {"user_id": bob.id},
	} {
		vera.refused(ctx, t, method, fields, 403, "only moderators")
	}

	// The owner manages the list, and each change is in the audit log.
	bob.refused(ctx, t, "chat:moderators", map[string]any{"action": "vip", "name": "bob"}, 403, "channel owner required")
	for _, action := range []string{"vips", "vip", "unvip"} {
		var names []string
		alice.rpc(ctx, t, "chat:moderators", map[string]any{"action": action, "name": "vera"}, &names)
		if !slices.Equal(names, []string{"vera"}) {
			t.Fatalf("%s: names = %v", action, names)
		}
	}
	admin := join(ctx, t, s.gateways[0], account{"boss", "admin"}, channel)
	var log struct{ Actions []chat.Action }
	admin.rpc(ctx, t, "chat:audit", nil, &log)
	var changes []string
	for _, entry := range log.Actions {
		if (entry.Type == "vip" || entry.Type == "unvip") && entry.User == "vera" && entry.Moderator == "alice" {
			changes = append(changes, entry.Type)
		}
	}
	// Newest first; reading the list is not a change.
	if !slices.Equal(changes, []string{"unvip", "vip"}) {
		t.Fatalf("audit log = %+v", log.Actions)
	}
}
