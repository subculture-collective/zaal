package auth_test

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

func TestChannelNames(t *testing.T) {
	e := newEnv(t)
	e.as(t, "Alice", auth.Streamer)
	e.as(t, "boss", auth.Admin)
	_, user := e.as(t, "carol", auth.Streamer)
	e.signUp(t, "viewer")

	names := func(broadcasts ...string) map[string]string {
		t.Helper()
		got, err := e.service.ChannelNames(t.Context(), broadcasts)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	got := names("alice.hang", "boss.hang", "carol.hang", "viewer.hang", "nobody.hang", "alice", "Alice.hang", "alice.hang/transcode.hang")
	want := map[string]string{"alice.hang": "Alice", "boss.hang": "boss", "carol.hang": "carol"}
	if !maps.Equal(got, want) {
		t.Fatalf("channels = %v, want %v", got, want)
	}
	if got := names(); len(got) != 0 {
		t.Fatalf("channels of nothing = %v", got)
	}

	// Losing the role ends the channel.
	admin, _ := e.as(t, "demoter", auth.Admin)
	expect(t, "demote", admin.do(http.MethodPut, "/api/admin/users/"+user["id"].(string)+"/role", map[string]string{"role": "viewer"}), http.StatusOK)
	if got := names("carol.hang"); len(got) != 0 {
		t.Fatalf("channels after demotion = %v", got)
	}
}

// A channel moderator keeps the viewer role and gets a grant for one room.
func (e *env) channelModerator(t *testing.T) *client {
	t.Helper()
	_, owner := e.as(t, "roomowner", auth.Streamer)
	c, user := e.as(t, "roommod", auth.Viewer)
	room, actor := owner["id"].(string), user["id"].(string)
	if _, err := e.db.Exec(t.Context(), "INSERT INTO channel_moderators VALUES ($1,$2)", room, actor); err != nil {
		t.Fatal(err)
	}
	if ok, err := auth.CanModerate(t.Context(), e.db, actor, room); err != nil || !ok {
		t.Fatalf("expected active channel grant, got %v, %v", ok, err)
	}
	return c
}

func TestCanModerate(t *testing.T) {
	e := newEnv(t)
	account := func(name string, role auth.Role) string { _, u := e.as(t, name, role); return u["id"].(string) }
	owner, other := account("Alice", auth.Streamer), account("Bob", auth.Streamer)
	viewer := account("Claire", auth.Viewer)
	check := func(actor, channel string, want bool) {
		t.Helper()
		if got, err := auth.CanModerate(t.Context(), e.db, actor, channel); err != nil || got != want {
			t.Fatalf("CanModerate=%v,%v want %v", got, err, want)
		}
	}
	check(owner, owner, true)
	check(owner, other, false)
	check(account("Tracy", auth.Moderator), other, true)
	check(account("Dana", auth.Admin), owner, true)
	check(viewer, owner, false)
	if _, err := e.db.Exec(t.Context(), "INSERT INTO channel_moderators VALUES ($1,$2)", owner, viewer); err != nil {
		t.Fatal(err)
	}
	check(viewer, owner, true)
	check(viewer, other, false)
}

func TestChannelArrivals(t *testing.T) {
	e := newEnv(t)
	_, owner := e.as(t, "alice", auth.Streamer)
	_, bob := e.as(t, "bob", auth.Viewer)
	_, reader := e.as(t, "reader", auth.Viewer)
	check := func(user map[string]any, want int) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"actor": user["id"], "channel": "alice", "action": "arrival"})
		req := httptest.NewRequest("POST", "/internal/moderators", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		e.service.InternalHandler().ServeHTTP(w, req)
		var result struct {
			Arrivals  int
			CreatedMS int64
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil || result.Arrivals != want || result.CreatedMS <= 0 {
			t.Fatalf("expected %d arrivals, got %s", want, w.Body)
		}
	}
	check(bob, 1)
	check(bob, 1)
	check(reader, 2)
	if _, err := e.db.Exec(t.Context(), "UPDATE chat_arrivals SET arrived_at=now()-interval '2 minutes' WHERE channel_id=$1", owner["id"]); err != nil {
		t.Fatal(err)
	}
	if _, err := e.db.Exec(t.Context(), "UPDATE users SET created_at=now()-interval '2 days' WHERE id=$1", bob["id"]); err != nil {
		t.Fatal(err)
	}
	check(bob, 0)
	check(reader, 1)
}

// VIPs are granted like moderators, by the owner alone, and moderate nothing.
func TestChannelVIPs(t *testing.T) {
	e := newEnv(t)
	account := func(name string, role auth.Role) string { _, u := e.as(t, name, role); return u["id"].(string) }
	owner := account("alice", auth.Streamer)
	bob, mod := account("Bob", auth.Viewer), account("mona", auth.Viewer)
	type result struct {
		Allowed, VIP bool
		Names        []string
		Error        string
	}
	call := func(channel, actor, action, name string, want int) (out result) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"channel": channel, "actor": actor, "action": action, "name": name})
		req := httptest.NewRequest("POST", "/internal/moderators", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		e.service.InternalHandler().ServeHTTP(w, req)
		if w.Code != want || json.Unmarshal(w.Body.Bytes(), &out) != nil {
			t.Fatalf("%s %s: status %d, %s", action, name, w.Code, w.Body)
		}
		return out
	}
	call("alice", owner, "grant", "mona", 200)
	if got := call("alice", owner, "vip", "bob", 200); !slices.Equal(got.Names, []string{"Bob"}) {
		t.Fatalf("VIPs = %v", got.Names)
	}
	if got := call("alice", owner, "vip", "bob", 400); got.Error != "VIP list already up to date" {
		t.Fatalf("a second grant: %q", got.Error)
	}
	call("alice", owner, "vip", "alice", 400)
	// The two lists are apart.
	if got := call("alice", owner, "list", "", 200); !slices.Equal(got.Names, []string{"mona"}) {
		t.Fatalf("moderators = %v", got.Names)
	}
	if got := call("alice", bob, "check", "", 200); !got.VIP || got.Allowed {
		t.Fatalf("a VIP's check = %+v", got)
	}
	if ok, err := auth.CanModerate(t.Context(), e.db, bob, owner); err != nil || ok {
		t.Fatalf("a VIP can moderate: %v, %v", ok, err)
	}
	// A moderator is not the owner, and no other channel counts the grant.
	call("alice", mod, "vip", "mona", 403)
	call("alice", bob, "vips", "", 403)
	if got := call("nobody", bob, "check", "", 200); got.VIP {
		t.Fatal("a VIP of a channel that does not exist")
	}
	if got := call("alice", owner, "unvip", "bob", 200); len(got.Names) != 0 {
		t.Fatalf("VIPs after removal = %v", got.Names)
	}
	if got := call("alice", bob, "check", "", 200); got.VIP {
		t.Fatal("still a VIP after removal")
	}
}
