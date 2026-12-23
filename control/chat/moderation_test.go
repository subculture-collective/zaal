package chat_test

import (
	"context"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"github.com/subculture-collective/zaal/control/chat"
)

// TestModeration covers each moderator action and limit through two gateways.
// Each subtest has a channel of its own; the senders' rate limit is out of the
// way, and TestUserRateLimit covers it.
func TestModeration(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	config := unlimited
	config.Blocklist = []string{"spam", "buy followers"}
	s := startStack(ctx, t, config)

	// room joins two viewers and a moderator, across both gateways.
	room := func(t *testing.T, channel string) (alice, bob, mod *member) {
		return join(ctx, t, s.gateways[0], viewer("alice"), channel),
			join(ctx, t, s.gateways[1], viewer("bob"), channel),
			join(ctx, t, s.gateways[1], moderator("mod"), channel)
	}

	t.Run("blocked term", func(t *testing.T) {
		alice, bob, _ := room(t, "chat:blocked")
		alice.refused(ctx, t, "chat:send", map[string]any{"text": "Buy FOLLOWERS now!"}, 422, "your message contains a blocked term")
		// Moderators are held to the list too.
		mod := join(ctx, t, s.gateways[0], moderator("mod"), "chat:blocked")
		mod.refused(ctx, t, "chat:send", map[string]any{"text": "spam"}, 422, "blocked term")

		// Only the sender heard of it: the next thing anyone gets is the next message.
		next := alice.send(ctx, t, "a spammer is not on the list")
		for _, m := range []*member{alice, bob, mod} {
			if got := m.next(ctx, t).msg; !reflect.DeepEqual(got, next) {
				t.Fatalf("%s got %+v, want only %+v", m.name, got, next)
			}
		}
		if got := bob.history(ctx, t).Messages; !reflect.DeepEqual(got, []chat.Message{next}) {
			t.Fatalf("history = %+v, want only %+v", got, next)
		}
	})

	t.Run("delete", func(t *testing.T) {
		alice, bob, mod := room(t, "chat:delete")
		watcher := join(ctx, t, s.gateways[0], guest(), "chat:delete")
		before := alice.send(ctx, t, "before")
		unwanted := alice.send(ctx, t, "my home address is 12 Example Street")
		after := bob.send(ctx, t, "after")

		bob.refused(ctx, t, "chat:delete", map[string]any{"id": unwanted.ID}, 403, "only moderators")
		watcher.refused(ctx, t, "chat:delete", map[string]any{"id": unwanted.ID}, 403, "only moderators")
		var done chat.Event
		mod.rpc(ctx, t, "chat:delete", map[string]any{"id": unwanted.ID}, &done)

		for _, m := range []*member{alice, bob, mod, watcher} {
			got := m.nextEvent(ctx, t)
			if got != done || got.Type != "delete" || got.ID != unwanted.ID || got.Channel != "chat:delete" {
				t.Fatalf("%s got %+v, want the deletion of %s", m.name, got, unwanted.ID)
			}
		}
		for _, m := range []*member{alice, watcher, join(ctx, t, s.gateways[1], guest(), "chat:delete")} {
			history := m.history(ctx, t)
			if !reflect.DeepEqual(history.Messages, []chat.Message{before, after}) {
				t.Fatalf("history = %+v, want %+v and %+v", history.Messages, before, after)
			}
			if !slices.Equal(history.Deleted, []string{unwanted.ID}) {
				t.Fatalf("history lists deletions %v, want %s", history.Deleted, unwanted.ID)
			}
		}
		// The log no longer holds the text at all.
		for _, data := range stored(ctx, t, s, "chatlog.delete") {
			if strings.Contains(data, "Example Street") {
				t.Fatalf("the log still holds %s", data)
			}
		}
		if got := len(stored(ctx, t, s, "chatlog.delete")); got != 2 {
			t.Fatalf("the log holds %d messages, want 2", got)
		}
		// A message the log no longer has can still be removed from screens.
		mod.rpc(ctx, t, "chat:delete", map[string]any{"id": unwanted.ID}, nil)
		if got := bob.nextEvent(ctx, t); got.ID != unwanted.ID {
			t.Fatalf("second deletion = %+v", got)
		}
	})

	t.Run("time-out", func(t *testing.T) {
		alice, bob, mod := room(t, "chat:timeout")
		elsewhere := join(ctx, t, s.gateways[0], viewer("alice"), "chat:timeout.elsewhere")
		said := alice.send(ctx, t, "something rude")
		kept := bob.send(ctx, t, "bob stays")
		var done chat.Event
		start := time.Now()
		mod.rpc(ctx, t, "chat:timeout", map[string]any{"user_id": alice.id, "seconds": 2}, &done)
		if got := bob.nextEvent(ctx, t); got != done || got.Type != "timeout" || got.UserID != alice.id ||
			got.UntilMS < start.Add(2*time.Second).UnixMilli() || got.UntilMS > time.Now().Add(2*time.Second).UnixMilli() {
			t.Fatalf("time-out = %+v", got)
		}
		alice.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 426, "you are timed out for another 2s")
		if got := alice.history(ctx, t).Room; got.TimeoutMS <= 0 || got.TimeoutMS > 2000 || got.Banned {
			t.Fatalf("room of the timed-out user = %+v, want up to 2s left", got)
		}
		if got := bob.history(ctx, t).Room; got.TimeoutMS != 0 {
			t.Fatalf("room of another user = %+v, want no time-out", got)
		}
		// Her earlier messages leave history, and are listed as deleted for screens that show them.
		history := bob.history(ctx, t)
		if !reflect.DeepEqual(history.Messages, []chat.Message{kept}) || !slices.Equal(history.Deleted, []string{said.ID}) {
			t.Fatalf("history after the time-out = %+v, deleted %v; want only %+v, and %s deleted", history.Messages, history.Deleted, kept, said.ID)
		}
		others := bob.send(ctx, t, "others still talk")
		elsewhere.send(ctx, t, "and alice talks elsewhere")
		time.Sleep(time.Until(time.UnixMilli(done.UntilMS)) + 100*time.Millisecond)
		back := alice.send(ctx, t, "back again")
		// What she says after it stays, and ending the time-out does not bring the rest back.
		if got := mod.history(ctx, t).Messages; !reflect.DeepEqual(got, []chat.Message{kept, others, back}) {
			t.Fatalf("history after the time-out ended = %+v, want %+v, %+v and %+v", got, kept, others, back)
		}
	})

	t.Run("ban", func(t *testing.T) {
		alice, bob, mod := room(t, "chat:ban")
		bob.refused(ctx, t, "chat:ban", map[string]any{"user_id": alice.id}, 403, "only moderators")
		said := alice.send(ctx, t, "still here")

		mod.rpc(ctx, t, "chat:ban", map[string]any{"user_id": alice.id}, nil)
		if got := bob.nextEvent(ctx, t); got.Type != "ban" || got.UserID != alice.id {
			t.Fatalf("ban = %+v", got)
		}
		alice.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 425, "you are banned from this channel")
		if got := alice.history(ctx, t).Room; !got.Banned || got.UserID != alice.id {
			t.Fatalf("room of the banned user = %+v", got)
		}
		if got := bob.history(ctx, t); len(got.Messages) != 0 || !slices.Equal(got.Deleted, []string{said.ID}) {
			t.Fatalf("history after the ban = %+v, deleted %v; want none, and %s deleted", got.Messages, got.Deleted, said.ID)
		}
		// Moderators still read it in her history.
		var theirs chat.UserHistory
		mod.rpc(ctx, t, "chat:user", map[string]any{"user_id": alice.id}, &theirs)
		if !slices.ContainsFunc(theirs.Messages, func(m chat.Message) bool { return m.ID == said.ID }) {
			t.Fatalf("her history = %+v, want %s in it", theirs.Messages, said.ID)
		}
		// The ban is on the account, on any connection and after a restart.
		again := join(ctx, t, s.gateways[1], viewer("alice"), "chat:ban")
		s.restart()
		again.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 425, "banned")
		// A time-out does not shorten a ban.
		mod.rpc(ctx, t, "chat:timeout", map[string]any{"user_id": alice.id, "seconds": 1}, nil)
		time.Sleep(1100 * time.Millisecond)
		alice.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 425, "banned")
		bob.send(ctx, t, "others still talk")

		alice.refused(ctx, t, "chat:unban", map[string]any{"user_id": alice.id}, 403, "only moderators")
		mod.rpc(ctx, t, "chat:timeout", map[string]any{"user_id": alice.id, "seconds": 600}, nil)
		mod.rpc(ctx, t, "chat:unban", map[string]any{"user_id": alice.id}, nil)
		alice.send(ctx, t, "back again")
	})

	t.Run("clear chat", func(t *testing.T) {
		alice, bob, mod := room(t, "chat:clear")
		elsewhere := join(ctx, t, s.gateways[0], viewer("alice"), "chat:clear.elsewhere")
		said := alice.send(ctx, t, "before the clear")
		bob.send(ctx, t, "me too")
		kept := elsewhere.send(ctx, t, "other channels keep theirs")

		bob.refused(ctx, t, "chat:clear", nil, 403, "only moderators")
		var done chat.Event
		mod.rpc(ctx, t, "chat:clear", nil, &done)
		for _, m := range []*member{alice, bob, mod} {
			if got := m.nextEvent(ctx, t); got != done || got.Type != "clear" || got.By != "mod" || got.AtMS == 0 {
				t.Fatalf("%s got %+v, want the clear", m.name, got)
			}
		}
		var log chat.AuditLog
		join(ctx, t, s.gateways[0], admin("boss"), "chat:clear").rpc(ctx, t, "chat:audit", nil, &log)
		if got := log.Actions[0]; got.Type != "clear" || got.Moderator != "mod" || got.Channel != "chat:clear" || got.AtMS != done.AtMS {
			t.Fatalf("latest audit entry = %+v, want mod's clear", got)
		}
		// History leaves out everything from before it, on any connection and after a restart.
		after := bob.send(ctx, t, "after the clear")
		s.restart()
		newcomer := join(ctx, t, s.gateways[1], guest(), "chat:clear")
		for _, m := range []*member{newcomer, alice} {
			history := m.history(ctx, t)
			if !reflect.DeepEqual(history.Messages, []chat.Message{after}) || history.ClearedMS != done.AtMS || len(history.Deleted) != 0 {
				t.Fatalf("history after the clear = %+v, cleared %d, deleted %v; want only %+v, cleared at %d",
					history.Messages, history.ClearedMS, history.Deleted, after, done.AtMS)
			}
		}
		if got := elsewhere.history(ctx, t); !reflect.DeepEqual(got.Messages, []chat.Message{kept}) || got.ClearedMS != 0 {
			t.Fatalf("history of another channel = %+v, cleared %d; want %+v", got.Messages, got.ClearedMS, kept)
		}
		// Moderators still read what was said in each user's history.
		var theirs chat.UserHistory
		mod.rpc(ctx, t, "chat:user", map[string]any{"user_id": alice.id}, &theirs)
		if !slices.ContainsFunc(theirs.Messages, func(m chat.Message) bool { return m.ID == said.ID }) {
			t.Fatalf("her history = %+v, want %s in it", theirs.Messages, said.ID)
		}
	})

	t.Run("slow mode", func(t *testing.T) {
		alice, bob, mod := room(t, "chat:slow")
		elsewhere := join(ctx, t, s.gateways[0], viewer("alice"), "chat:slow.elsewhere")
		bob.refused(ctx, t, "chat:slow", map[string]any{"seconds": 2}, 403, "only moderators")
		mod.rpc(ctx, t, "chat:slow", map[string]any{"seconds": 2}, nil)
		if got := bob.nextEvent(ctx, t); got.Type != "slow" || got.SlowSeconds == nil || *got.SlowSeconds != 2 {
			t.Fatalf("slow mode = %+v", got)
		}
		start := time.Now()
		alice.send(ctx, t, "one")
		alice.refused(ctx, t, "chat:send", map[string]any{"text": "two"}, 429, "slow mode: one message every 2s; try again in 2s")
		if got := alice.history(ctx, t).Room; got.SlowSeconds != 2 || got.SlowWaitMS <= 0 || got.SlowWaitMS > 2000 || got.Moderator {
			t.Fatalf("room after sending in slow mode = %+v", got)
		}
		if got := bob.history(ctx, t).Room; got.SlowSeconds != 2 || got.SlowWaitMS != 0 {
			t.Fatalf("room before sending in slow mode = %+v", got)
		}
		if got := mod.history(ctx, t).Room; !got.Moderator || got.SlowWaitMS != 0 {
			t.Fatalf("room of a moderator = %+v", got)
		}
		bob.send(ctx, t, "each user waits alone")
		mod.send(ctx, t, "moderators")
		mod.send(ctx, t, "do not wait")
		elsewhere.send(ctx, t, "other channels are not slow")
		elsewhere.send(ctx, t, "at all")
		time.Sleep(time.Until(start.Add(2100 * time.Millisecond)))
		alice.send(ctx, t, "two")

		mod.rpc(ctx, t, "chat:slow", map[string]any{"seconds": 0}, nil)
		if got := alice.history(ctx, t).Messages; len(got) != 5 {
			t.Fatalf("history = %+v, want the 5 accepted messages", got)
		}
		alice.send(ctx, t, "three")
		alice.send(ctx, t, "four")
	})
}

// TestUserRateLimit lets each account send 3 messages at once and then one a
// second, wherever it sends them.
func TestUserRateLimit(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	s := startStack(ctx, t, chat.Config{UserInterval: time.Second, UserBurst: 3})
	alice := join(ctx, t, s.gateways[0], viewer("alice"), "chat:fast")
	second := join(ctx, t, s.gateways[1], viewer("alice"), "chat:fast.other")
	bob := join(ctx, t, s.gateways[1], viewer("bob"), "chat:fast")
	mod := join(ctx, t, s.gateways[1], moderator("mod"), "chat:fast")

	start := time.Now()
	for range 3 {
		alice.send(ctx, t, "quick")
	}
	alice.refused(ctx, t, "chat:send", map[string]any{"text": "too quick"}, 429, "you are sending too fast; try again in 1s")
	second.refused(ctx, t, "chat:send", map[string]any{"text": "too quick"}, 429, "too fast")
	bob.send(ctx, t, "my own limit")
	for range 3 {
		mod.send(ctx, t, "moderators are limited too")
	}
	mod.refused(ctx, t, "chat:send", map[string]any{"text": "too quick"}, 429, "too fast")
	if got := len(bob.history(ctx, t).Messages); got != 7 {
		t.Fatalf("history holds %d messages, want the 7 accepted", got)
	}
	time.Sleep(time.Until(start.Add(1100 * time.Millisecond)))
	alice.send(ctx, t, "and again")
}

// stored returns the data a JetStream stream holds on one of the log's subjects.
func stored(ctx context.Context, t *testing.T, s *stack, subject string) []string {
	t.Helper()
	js, err := jetstream.New(s.nc)
	if err != nil {
		t.Fatal(err)
	}
	stream, err := js.Stream(ctx, "CHAT")
	if err != nil {
		t.Fatal(err)
	}
	info, err := stream.Info(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var data []string
	for seq := info.State.FirstSeq; seq <= info.State.LastSeq; seq++ {
		msg, err := stream.GetMsg(ctx, seq)
		if err != nil {
			continue // Deleted.
		}
		if msg.Subject == subject {
			data = append(data, string(msg.Data))
		}
	}
	return data
}
