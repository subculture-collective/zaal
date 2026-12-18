package auth_test

import (
	"maps"
	"net/http"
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
