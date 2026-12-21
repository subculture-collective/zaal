package chat_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/centrifugal/centrifuge-go"

	"github.com/subculture-collective/zaal/control/chat"
)

// early subscribes a member to their channel's mods channel and returns what arrives there.
func early(ctx context.Context, t *testing.T, m *member) (chan delivery, error) {
	t.Helper()
	inbox := make(chan delivery, 16)
	channel := "mods:" + strings.TrimPrefix(m.channel, "chat:")
	err := subscribe(ctx, t, m.client, channel, func(sub *centrifuge.Subscription) {
		sub.OnPublication(func(e centrifuge.PublicationEvent) {
			var batch chat.Batch
			if err := json.Unmarshal(e.Data, &batch); err != nil || batch.Type != "batch" || batch.Channel != m.channel {
				t.Errorf("publication on %s: %s: %v", channel, e.Data, err)
			}
			for _, msg := range batch.Messages {
				offer(inbox, delivery{msg, time.Now()})
			}
		})
	})
	return inbox, err
}

func texts(messages []chat.Message) string {
	var all []string
	for _, msg := range messages {
		all = append(all, msg.Text)
	}
	return strings.Join(all, ", ")
}

func TestChatDelay(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	// controld, knowing dave as a moderator of alice's channel only.
	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var asked struct{ Channel, Actor string }
		_ = json.NewDecoder(r.Body).Decode(&asked)
		allowed := r.URL.Path == "/internal/moderators" && asked.Channel == "alice" && asked.Actor == "user-dave"
		_ = json.NewEncoder(w).Encode(map[string]bool{"allowed": allowed})
	}))
	defer control.Close()
	cfg := unlimited
	cfg.Control = chat.NewFollowClient(control.URL)
	s := startStack(ctx, t, cfg)
	const channel = "chat:alice.hang"
	mod := join(ctx, t, s.gateways[0], moderator("mod"), channel)
	alice := join(ctx, t, s.gateways[1], account{"Alice", "streamer"}, channel)
	bob := join(ctx, t, s.gateways[0], viewer("bob"), channel)
	carol := join(ctx, t, s.gateways[1], viewer("carol"), channel)
	anyone := join(ctx, t, s.gateways[1], guest(), channel)
	dave := join(ctx, t, s.gateways[0], viewer("dave"), channel)

	// Only those who moderate the channel may read ahead of the delay.
	modEarly, err := early(ctx, t, mod)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := early(ctx, t, alice); err != nil {
		t.Fatalf("the streamer: %v", err)
	}
	if _, err := early(ctx, t, dave); err != nil {
		t.Fatalf("the channel's moderator: %v", err)
	}
	for _, who := range []*member{carol, anyone} {
		if _, err := early(ctx, t, who); err == nil {
			t.Fatalf("%s subscribed to the moderators' channel", who.name)
		}
	}

	bob.refused(ctx, t, "chat:delay", map[string]any{"seconds": 2}, 403, "only moderators")
	mod.refused(ctx, t, "chat:delay", map[string]any{"seconds": 3}, 400, "0, 2, 4 or 6")
	dave.rpc(ctx, t, "chat:delay", map[string]any{"seconds": 2}, nil)
	if event := anyone.nextEvent(ctx, t); event.Type != "delay" || event.DelaySeconds == nil || *event.DelaySeconds != 2 {
		t.Fatalf("delay event = %+v", event)
	}
	if room := carol.history(ctx, t).Room; room.DelaySeconds != 2 {
		t.Fatalf("room = %+v, want a 2 s delay", room)
	}

	sent := time.Now()
	keep := bob.send(ctx, t, "keep")
	removed := bob.send(ctx, t, "remove")
	if keep.ReleaseAtMS != keep.ReceivedAtMS+2000 {
		t.Fatalf("release_at_ms = %d, received at %d", keep.ReleaseAtMS, keep.ReceivedAtMS)
	}
	for _, want := range []chat.Message{keep, removed} {
		got := <-modEarly
		if got.msg.ID != want.ID || got.at.Sub(sent) > time.Second {
			t.Fatalf("the moderator got %q after %v", got.msg.Text, got.at.Sub(sent))
		}
	}
	// A reply must not show the message before its time, not even as a quote.
	var answer chat.Message
	mod.rpc(ctx, t, "chat:send", map[string]any{"text": "answer", "reply_to": removed.ID}, &answer)
	if answer.ReleaseAtMS != removed.ReleaseAtMS {
		t.Fatalf("a reply to a waiting message is due at %d, the message at %d", answer.ReleaseAtMS, removed.ReleaseAtMS)
	}

	// Until then only the sender and moderators can read it anywhere.
	for _, want := range []struct {
		who      *member
		messages string
	}{
		{carol, ""}, {anyone, ""}, {bob, "keep, remove"},
		{mod, "keep, remove, answer"}, {alice, "keep, remove, answer"}, {dave, "keep, remove, answer"},
	} {
		if got := texts(want.who.history(ctx, t).Messages); got != want.messages {
			t.Fatalf("%s reads %q from history during the delay, want %q", want.who.name, got, want.messages)
		}
	}
	replayed := func() string {
		var page chat.Replay
		carol.rpc(ctx, t, "chat:replay", map[string]any{
			"from_ms": sent.Add(-time.Second).UnixMilli(), "to_ms": time.Now().Add(time.Minute).UnixMilli(),
		}, &page)
		return texts(page.Messages)
	}
	carded := func() string {
		var card chat.Card
		anyone.rpc(ctx, t, "chat:card", map[string]any{"user_id": bob.id}, &card)
		return texts(card.Messages)
	}
	if got := replayed() + carded(); got != "" {
		t.Fatalf("replay and card show %q during the delay", got)
	}

	mod.rpc(ctx, t, "chat:delete", map[string]any{"id": removed.ID}, nil)
	for _, want := range []string{"keep", "answer"} {
		got := carol.next(ctx, t)
		if got.msg.Text != want {
			t.Fatalf("carol got %q, want %q", got.msg.Text, want)
		}
		if got.at.UnixMilli() < got.msg.ReleaseAtMS {
			t.Fatalf("carol got %q %d ms early", want, got.msg.ReleaseAtMS-got.at.UnixMilli())
		}
		if want == "answer" && (got.msg.Reply == nil || got.msg.Reply.Text != "") {
			t.Fatalf("the reply to a deleted message quotes %+v", got.msg.Reply)
		}
	}

	// Moderators and the streamer are not held back.
	for _, from := range []*member{mod, alice} {
		start := time.Now()
		ack := from.send(ctx, t, "hello from "+from.name)
		got := carol.next(ctx, t)
		if got.msg.ID != ack.ID || ack.ReleaseAtMS != 0 || got.at.Sub(start) > maxDelivery {
			t.Fatalf("%s: carol got %q after %v, release_at_ms %d", from.name, got.msg.Text, got.at.Sub(start), ack.ReleaseAtMS)
		}
	}

	// A time-out during the delay keeps the message from everyone, for good.
	spam := bob.send(ctx, t, "spam")
	mod.rpc(ctx, t, "chat:timeout", map[string]any{"user_id": bob.id, "seconds": 1}, nil)
	select {
	case got := <-carol.inbox:
		t.Fatalf("carol got %q after the time-out", got.msg.Text)
	case <-time.After(time.Until(time.UnixMilli(spam.ReleaseAtMS)) + 500*time.Millisecond):
	}
	for name, got := range map[string]string{
		"history": texts(carol.history(ctx, t).Messages), "replay": replayed(), "card": carded(),
	} {
		if strings.Contains(got, "spam") || strings.Contains(got, "remove") {
			t.Fatalf("%s shows %q", name, got)
		}
	}

	mod.rpc(ctx, t, "chat:delay", map[string]any{"seconds": 0}, nil)
	start := time.Now()
	now := carol.send(ctx, t, "no delay")
	got := anyone.next(ctx, t)
	for got.msg.ID != now.ID { // the guest's inbox still holds the earlier ones
		got = anyone.next(ctx, t)
	}
	if now.ReleaseAtMS != 0 || got.at.Sub(start) > maxDelivery {
		t.Fatalf("with the delay off: release_at_ms %d, delivered after %v", now.ReleaseAtMS, got.at.Sub(start))
	}

	// The gateways ask again, so that a lost role ends the subscription.
	refresh := func(role string) string {
		body := `{"user":"user-x","channel":"mods:alice.hang","meta":{"name":"x","role":"` + role + `"}}`
		response := httptest.NewRecorder()
		s.service.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/centrifugo/sub_refresh", strings.NewReader(body)))
		return response.Body.String()
	}
	if got := refresh("viewer"); !strings.Contains(got, `"expired":true`) {
		t.Fatalf("a viewer's refresh: %s", got)
	}
	if got := refresh("moderator"); !strings.Contains(got, `"expire_at":`) {
		t.Fatalf("a moderator's refresh: %s", got)
	}
}
