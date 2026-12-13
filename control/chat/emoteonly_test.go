package chat_test

import (
	"context"
	"testing"
	"time"
)

// fakeEmotes is controld's emotes: each channel's codes.
type fakeEmotes map[string]map[string]bool

func (f fakeEmotes) Codes(_ context.Context, channel string) (map[string]bool, error) {
	return f[channel], nil
}

func TestEmoteOnly(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	config := unlimited
	config.Emotes = fakeEmotes{"alice": {"aliceWave": true, "GG": true}}
	s := startStack(ctx, t, config)
	const channel = "chat:alice.hang"
	alice := join(ctx, t, s.gateways[0], viewer("alice"), channel)
	bob := join(ctx, t, s.gateways[1], viewer("bob"), channel)
	mod := join(ctx, t, s.gateways[1], moderator("mod"), channel)
	on := map[string]any{"on": true}

	bob.refused(ctx, t, "chat:emoteonly", on, 403, "only moderators")
	mod.rpc(ctx, t, "chat:emoteonly", on, nil)
	if got := bob.nextEvent(ctx, t); got.Type != "emoteonly" || got.EmoteOnly == nil || !*got.EmoteOnly {
		t.Fatalf("emote-only event = %+v", got)
	}
	if got := bob.history(ctx, t).Room; !got.EmoteOnly {
		t.Fatalf("room = %+v, want emote-only", got)
	}

	for _, text := range []string{"hello", "GG well played", "aliceWaves", "gg", "🔥 hi", ":fire: ok"} {
		bob.refused(ctx, t, "chat:send", map[string]any{"text": text}, 415, "emote-only chat: send only emotes and emoji")
	}
	for _, text := range []string{"GG", "aliceWave  GG", "🔥🔥", "👍🏽 ❤️", "🏳️‍🌈", "1️⃣", ":fire::fire:", "GG🔥"} {
		bob.send(ctx, t, text)
	}
	alice.send(ctx, t, "the streamer is exempt")
	mod.send(ctx, t, "and so are moderators")

	mod.rpc(ctx, t, "chat:emoteonly", map[string]any{"on": false}, nil)
	bob.send(ctx, t, "words again")
	if got := bob.history(ctx, t).Room; got.EmoteOnly {
		t.Fatalf("room after emote-only chat ended = %+v", got)
	}
	mod.refused(ctx, t, "chat:emoteonly", map[string]any{}, 400, "on must be true or false")

	// Without controld's emotes, as on a channel with no streamer, only emoji pass.
	other := join(ctx, t, s.gateways[0], moderator("mod"), "chat:test.room")
	other.rpc(ctx, t, "chat:emoteonly", on, nil)
	carol := join(ctx, t, s.gateways[0], viewer("carol"), "chat:test.room")
	carol.refused(ctx, t, "chat:send", map[string]any{"text": "GG"}, 415, "emote-only chat")
	carol.send(ctx, t, "🎉")
}
