package chat_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/subculture-collective/zaal/control/chat"
)

func TestHeldWatchEvent(t *testing.T) {
	type event struct {
		Channel, UserID, ID, Text, Action, Moderator string
		Held                                         bool
	}
	events := make(chan event, 8)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/internal/moderators" {
			_, _ = w.Write([]byte("{}"))
			return
		}
		if r.URL.Path != "/internal/safety" {
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(404)
			return
		}
		var e event
		if err := json.NewDecoder(r.Body).Decode(&e); err != nil {
			t.Error(err)
		}
		events <- e
		w.WriteHeader(204)
	}))
	defer server.Close()
	ctx := t.Context()
	cfg := unlimited
	cfg.Control = chat.NewFollowClient(server.URL)
	stack := startStack(ctx, t, cfg)
	const room = "chat:alice.hang"
	mod := join(ctx, t, stack.gateways[0], moderator("mod"), room)
	bob := join(ctx, t, stack.gateways[1], viewer("bob"), room)
	bob.history(ctx, t)
	if len(events) != 1 {
		t.Fatalf("want one arrival, got %d events", len(events))
	}
	if got := <-events; got.Action != "arrival" || got.UserID != bob.id || got.Channel != "alice" || got.Text != "" || got.Moderator != "" || got.ID != "" {
		t.Fatal("wrong arrival payload", got)
	}
	mod.rpc(ctx, t, "chat:links", map[string]any{"hold": true}, nil)
	held := bob.send(ctx, t, "example.org")
	mod.rpc(ctx, t, "chat:approve", map[string]any{"id": held.ID}, nil)
	mod.rpc(ctx, t, "chat:note", map[string]any{"user_id": bob.id, "reason": "private"}, nil)
	if len(events) != 2 {
		t.Fatalf("want one hold and one approval, got %d events", len(events))
	}
	if got := <-events; !got.Held || got.Text != held.Text || got.ID != held.ID || got.Channel != "alice" || got.UserID != bob.id {
		t.Fatal(got)
	}
	if got := <-events; got.Action != "approve" || got.ID != held.ID || got.Text != "" || got.Moderator != "mod" {
		t.Fatal(got)
	}
}
