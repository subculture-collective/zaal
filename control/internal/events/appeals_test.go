package events_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"

	"github.com/subculture-collective/zaal/control/internal/events"
)

func TestAppealsAreRecorded(t *testing.T) {
	h := newHistory(t)
	nc := broker(t, "-js", "-sd", t.TempDir())
	js, err := jetstream.New(nc)
	if err != nil {
		t.Fatal(err)
	}
	// As chatd creates it.
	if _, err := js.CreateStream(t.Context(), jetstream.StreamConfig{
		Name: "CHAT_APPEALS", Subjects: []string{"chatappeal.>"}, MaxMsgsPerSubject: 1,
	}); err != nil {
		t.Fatal(err)
	}
	at := time.Now().Add(-time.Minute).UnixMilli()
	send := func(subject, body string) {
		t.Helper()
		if _, err := js.Publish(t.Context(), subject, []byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	appeal := func(user, decision string) string {
		data, _ := json.Marshal(map[string]any{"user": user, "at_ms": at, "text": "sorry", "decision": decision})
		return string(data)
	}
	// Sent before controld started; then decided, not a streamer's channel, and unreadable.
	send("chatappeal.u1.4.1.alice.hang", appeal("River", ""))
	send("chatappeal.u2.5.1.alice.hang", appeal("Sol", "keep"))
	send("chatappeal.u3.6.1.viewer.hang", appeal("Ash", ""))
	send("chatappeal.u4.7.1.alice.hang", "not json")
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { events.RunAppeals(ctx, h.db, nc); close(done) }()
	defer func() { stop(); <-done }()
	// Read twice, recorded once.
	send("chatappeal.u1.4.1.alice.hang", appeal("River", ""))
	send("chatappeal.u5.8.1.alice.hang", appeal("Kit", ""))

	deadline := time.Now().Add(5 * time.Second)
	for {
		got := h.get("alice", "", 200)
		if len(got) == 2 {
			names := map[string]bool{got[0].Value: true, got[1].Value: true}
			if !names["River"] || !names["Kit"] || got[0].Type != "appeal" || got[0].At != at*1000 {
				t.Fatalf("kept %+v", got)
			}
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("kept %+v", got)
		}
		time.Sleep(20 * time.Millisecond)
	}
}
