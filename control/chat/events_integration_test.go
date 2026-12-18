package chat_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/centrifugal/centrifuge-go"

	"github.com/subculture-collective/zaal/control/internal/chattoken"
	"github.com/subculture-collective/zaal/control/internal/events"
)

func TestEventGrant(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	s := startStack(ctx, t, unlimited)
	const owner = "11111111-1111-1111-1111-111111111111"
	const other = "22222222-2222-2222-2222-222222222222"
	token, err := chattoken.Events(secret, owner, time.Now().Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	c := centrifuge.NewJsonClient(s.gateways[0], centrifuge.Config{Token: token})
	defer c.Close()
	ready := make(chan string, 2)
	got := make(chan centrifuge.ServerPublicationEvent, 8)
	c.OnSubscribed(func(e centrifuge.ServerSubscribedEvent) { ready <- e.Channel })
	c.OnPublication(func(e centrifuge.ServerPublicationEvent) { got <- e })
	if err := c.Connect(); err != nil {
		t.Fatal(err)
	}
	select {
	case ch := <-ready:
		if ch != "events:"+owner {
			t.Fatal(ch)
		}
	case <-ctx.Done():
		t.Fatal("no server subscription")
	}
	if err := subscribe(ctx, t, c, "events:"+other, nil); err == nil || ctx.Err() != nil {
		t.Fatal("expected explicit subscription denial")
	}
	(&member{client: c, channel: "chat:test.hang"}).refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 401, "sign in to send messages")
	publish := events.New(s.nc)
	// The gateway can report the server subscription before its raw NATS
	// subscription is live. Establish delivery before testing the first event.
	waitFor(ctx, t, "channel event broker", func() error {
		publish(owner, "probe", "")
		select {
		case msg := <-got:
			var e events.Event
			if json.Unmarshal(msg.Data, &e) != nil || e.Type != "probe" || msg.Channel != "events:"+owner {
				t.Fatal("wrong readiness event")
			}
			return nil
		case <-time.After(100 * time.Millisecond):
			return context.DeadlineExceeded
		}
	})
	publish(other, "clip", "private")
	var previous events.Event
	for _, kind := range []string{"follow", "live", "title", "category", "clip", "raid.out", "raid.in", "offline"} {
		publish(owner, kind, "")
		for {
			select {
			case msg := <-got:
				var e events.Event
				if json.Unmarshal(msg.Data, &e) != nil || msg.Channel != "events:"+owner {
					t.Fatal("unexpected publication")
				}
				// A delayed readiness probe may still be in flight.
				if e.Type == "probe" && previous.ID == "" {
					continue
				}
				if e.Type != kind || e.ID == "" || e.ID == previous.ID || e.At <= previous.At {
					t.Fatal("wrong event or order")
				}
				previous = e
			case <-ctx.Done():
				t.Fatalf("no publication of %s", kind)
			}
			break
		}
	}
}
