package auth

import (
	"bytes"
	"testing"
)

func TestHosts(t *testing.T) {
	alice := &User{Name: "Alice", Role: Streamer}
	for _, c := range []struct {
		who  string
		user *User
		room string
		want bool
	}{
		{"a streamer in their own room", alice, "alice", true},
		{"an admin in their own room", &User{Name: "Carol", Role: Admin}, "carol", true},
		{"a streamer in another's room", alice, "carol", false},
		{"an admin in another's room", &User{Name: "Carol", Role: Admin}, "alice", false},
		{"a room name that is not lower case", alice, "Alice", false},
		{"a viewer in a room of their name", &User{Name: "Vic", Role: Viewer}, "vic", false},
		{"a moderator in a room of their name", &User{Name: "Mo", Role: Moderator}, "mo", false},
		{"no one", nil, "alice", false},
		{"an empty room", alice, "", false},
	} {
		if got := hosts(c.user, c.room); got != c.want {
			t.Errorf("%s: hosts = %t", c.who, got)
		}
	}
}

func TestParseGuestIdentity(t *testing.T) {
	hash := bytes.Repeat([]byte{0xab}, 32)
	made := newGuestIdentity(hash)
	invite, ok := parseGuestIdentity(made)
	if !ok || !bytes.Equal(invite, hash[:inviteIDBytes]) {
		t.Fatalf("parse(%q) = %x, %t", made, invite, ok)
	}
	if other := newGuestIdentity(hash); other == made {
		t.Fatal("two guests got the same identity")
	}
	// A guest from before identities named their invite.
	if invite, ok := parseGuestIdentity("guest-abcdefghijkl"); !ok || invite != nil {
		t.Fatalf("old guest = %x, %t", invite, ok)
	}
	for _, id := range []string{
		"", "guest-", "user-1", "compositor", "streamer", "guest-abcdefghijk", "guest-abcdefghijklm",
		"guest-ABCDEFGHIJKL", "guest-abcdefghij10", "guest-abababababababab-abcdefghijkl-x",
		"guest-ababababababababab-abcdefghijkl", "guest-ABABABABABABABAB-abcdefghijkl", "xguest-abcdefghijkl",
		"guest-abcdefghijkl\n", "guest-abababababababab-abcdefghijkl\n",
	} {
		if _, ok := parseGuestIdentity(id); ok {
			t.Errorf("%q is a guest identity", id)
		}
	}
}
