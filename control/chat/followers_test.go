package chat_test

import (
	"context"
	"sync"
	"testing"
	"time"
)

// fakeFollows is controld's follows: when each user followed each channel.
type fakeFollows struct {
	mu   sync.Mutex
	when map[string]time.Time
}

func (f *fakeFollows) set(channel, userID string, at time.Time) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.when[channel+" "+userID] = at
}

func (f *fakeFollows) FollowedAt(_ context.Context, channel, userID string) (time.Time, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	at, ok := f.when[channel+" "+userID]
	return at, ok, nil
}

func TestFollowersOnly(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	follows := &fakeFollows{when: map[string]time.Time{}}
	config := unlimited
	config.Follows = follows
	s := startStack(ctx, t, config)
	const channel = "chat:alice.hang"
	alice := join(ctx, t, s.gateways[0], viewer("alice"), channel)
	bob := join(ctx, t, s.gateways[0], viewer("bob"), channel)
	carol := join(ctx, t, s.gateways[1], viewer("carol"), channel)
	dave := join(ctx, t, s.gateways[1], viewer("dave"), channel)
	mod := join(ctx, t, s.gateways[1], moderator("mod"), channel)
	watcher := join(ctx, t, s.gateways[0], guest(), channel)
	follows.set("alice", carol.id, time.Now().Add(-time.Hour))
	follows.set("alice", dave.id, time.Now())
	on := map[string]any{"on": true, "seconds": 600}

	bob.refused(ctx, t, "chat:followers", on, 403, "only moderators")
	mod.rpc(ctx, t, "chat:followers", on, nil)
	if got := bob.nextEvent(ctx, t); got.Type != "followers" || got.FollowersOnly == nil || !*got.FollowersOnly ||
		got.FollowersSeconds == nil || *got.FollowersSeconds != 600 {
		t.Fatalf("followers-only event = %+v", got)
	}

	bob.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 427, "followers-only chat: follow the channel to chat")
	dave.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 428, "followers-only chat: you can chat in 10m0s")
	carol.send(ctx, t, "followed an hour ago")
	alice.send(ctx, t, "the streamer is exempt")
	mod.send(ctx, t, "and so are moderators")

	if got := bob.history(ctx, t).Room; !got.FollowersOnly || got.FollowersSeconds != 600 || got.Following {
		t.Fatalf("room of a viewer who does not follow = %+v", got)
	}
	if got := dave.history(ctx, t).Room; !got.Following || got.FollowedMS < 1 || got.FollowedMS > 10_000 {
		t.Fatalf("room of a new follower = %+v, want followed just now", got)
	}
	if got := carol.history(ctx, t).Room; !got.Following || got.FollowedMS < 3_600_000 {
		t.Fatalf("room of an old follower = %+v, want followed an hour ago", got)
	}
	for _, m := range []*member{alice, mod} {
		if got := m.history(ctx, t).Room; !got.Following || got.FollowedMS != 0 {
			t.Fatalf("room of %s = %+v, want following with no time", m.name, got)
		}
	}
	if got := watcher.history(ctx, t).Room; !got.FollowersOnly || got.Following {
		t.Fatalf("room of a guest = %+v", got)
	}

	// Any follower, then off.
	mod.rpc(ctx, t, "chat:followers", map[string]any{"on": true, "seconds": 0}, nil)
	dave.send(ctx, t, "any follower now")
	bob.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 427, "follow the channel")
	follows.set("alice", bob.id, time.Now())
	bob.send(ctx, t, "followed just now")
	mod.rpc(ctx, t, "chat:followers", map[string]any{"on": false}, nil)
	if got := bob.history(ctx, t).Room; got.FollowersOnly || !got.Following {
		t.Fatalf("room after followers-only chat ended = %+v", got)
	}
	join(ctx, t, s.gateways[0], viewer("erin"), channel).send(ctx, t, "anyone again")

	// Out of range, or a channel with no streamer.
	mod.refused(ctx, t, "chat:followers", map[string]any{"on": true, "seconds": -1}, 400, "seconds must be 0 to 7776000")
	mod.refused(ctx, t, "chat:followers", map[string]any{"on": true, "seconds": 7776001}, 400, "seconds must be")
	other := join(ctx, t, s.gateways[0], moderator("mod"), "chat:test.room")
	other.refused(ctx, t, "chat:followers", on, 400, "no streamer to follow")
}
