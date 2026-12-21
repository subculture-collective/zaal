package chat_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
)

// TestOwnerModeratesOwnChat checks that a streamer moderates their own chat with no
// moderator role or grant, and nowhere else. controld decides who may moderate a room
// (auth.CanModerate, which counts the channel's owner); this fake answers as it does for
// a streamer who has granted nobody.
func TestOwnerModeratesOwnChat(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Channel, Actor string }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"allowed":   req.Actor == "user-"+req.Channel,
			"createdMS": time.Now().Add(-48 * time.Hour).UnixMilli(),
			"arrivals":  1,
		})
	}))
	defer control.Close()
	cfg := unlimited
	cfg.Control = chat.NewFollowClient(control.URL)
	s := startStack(ctx, t, cfg)

	const room = "chat:alice.hang"
	owner := join(ctx, t, s.gateways[0], account{"alice", "streamer"}, room)
	bob := join(ctx, t, s.gateways[1], viewer("bob"), room)
	carol := join(ctx, t, s.gateways[1], viewer("carol"), room)
	boss := join(ctx, t, s.gateways[0], admin("boss"), room)
	if !owner.history(ctx, t).Room.Moderator {
		t.Fatal("the owner's chat:history does not mark them a moderator")
	}

	start := time.Now().UnixMilli()
	unwanted := bob.send(ctx, t, "unwanted")
	owner.rpc(ctx, t, "chat:delete", map[string]any{"id": unwanted.ID}, nil)
	owner.rpc(ctx, t, "chat:warn", map[string]any{"user_id": bob.id, "reason": "be kind"}, nil)
	owner.rpc(ctx, t, "chat:timeout", map[string]any{"user_id": bob.id, "seconds": 60}, nil)
	owner.rpc(ctx, t, "chat:ban", map[string]any{"user_id": carol.id}, nil)
	owner.rpc(ctx, t, "chat:unban", map[string]any{"user_id": carol.id}, nil)
	on, off := true, false
	owner.rpc(ctx, t, "chat:slow", map[string]any{"seconds": 5}, nil)
	owner.rpc(ctx, t, "chat:links", map[string]any{"hold": on}, nil)
	owner.rpc(ctx, t, "chat:followers", map[string]any{"on": off}, nil)
	owner.rpc(ctx, t, "chat:emoteonly", map[string]any{"on": on}, nil)
	owner.rpc(ctx, t, "chat:clear", nil, nil)

	// The audit log names the streamer as the actor of each action.
	var audit chat.AuditLog
	boss.rpc(ctx, t, "chat:audit", nil, &audit)
	var got []string
	for _, a := range audit.Actions {
		if a.AtMS < start {
			continue
		}
		if a.ModeratorID != owner.id || a.Moderator != "alice" || a.Channel != room {
			t.Errorf("action %+v: want alice in %s", a, room)
		}
		got = append(got, a.Type)
	}
	if want := "clear emoteonly followers links slow unban ban timeout warn delete"; strings.Join(got, " ") != want {
		t.Fatalf("audit = %q, want %q", strings.Join(got, " "), want)
	}

	// The owner reads a user's record in their room only, as a channel moderator does.
	var history chat.UserHistory
	owner.rpc(ctx, t, "chat:user", map[string]any{"user_id": bob.id}, &history)
	for _, a := range history.Actions {
		if a.Channel != room {
			t.Errorf("record outside the room: %+v", a)
		}
	}

	// Another streamer's chat gives alice nothing, and the platform-wide calls stay closed.
	other := join(ctx, t, s.gateways[1], account{"alice", "streamer"}, "chat:dave.hang")
	dave := join(ctx, t, s.gateways[0], viewer("dave"), "chat:dave.hang")
	said := dave.send(ctx, t, "hello")
	if other.history(ctx, t).Room.Moderator {
		t.Fatal("alice is a moderator in dave's chat")
	}
	for _, call := range []struct {
		method string
		args   map[string]any
	}{
		{"chat:delete", map[string]any{"id": said.ID}},
		{"chat:warn", map[string]any{"user_id": dave.id}},
		{"chat:timeout", map[string]any{"user_id": dave.id, "seconds": 60}},
		{"chat:ban", map[string]any{"user_id": dave.id}},
		{"chat:unban", map[string]any{"user_id": dave.id}},
		{"chat:slow", map[string]any{"seconds": 5}},
		{"chat:clear", nil},
		{"chat:user", map[string]any{"user_id": dave.id}},
	} {
		t.Run(fmt.Sprintf("elsewhere %s", call.method), func(t *testing.T) {
			other.refused(ctx, t, call.method, call.args, 403, "only moderators")
		})
	}
	owner.refused(ctx, t, "chat:audit", nil, 403, "only admins")
}
