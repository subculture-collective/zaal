package chat_test

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"

	"github.com/subculture-collective/zaal/control/chat"
	"testing"
	"time"
)

func TestChannelCommands(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	s := startStack(ctx, t, chat.Config{})
	const ch = "chat:alice.hang"
	owner := join(ctx, t, s.gateways[0], account{"Alice", "streamer"}, ch)
	fan := join(ctx, t, s.gateways[0], viewer("bob"), ch)
	update := map[string]any{"commands": map[string]string{"prefix": "?", "lines": "hi ?hi $(user)"}}
	fan.refused(ctx, t, "chat:commands", update, 403, "owner")
	owner.refused(ctx, t, "chat:commands", map[string]any{"channel": "chat:bob.hang"}, 403, "owner")
	owner.rpc(ctx, t, "chat:commands", update, nil)
	other := join(ctx, t, s.gateways[0], viewer("pat"), "chat:bob.hang")
	other.send(ctx, t, "?hi")
	if len(other.history(ctx, t).Messages) != 1 {
		t.Fatal("cross-channel reply")
	}
	fan.send(ctx, t, "!hi")
	fan.send(ctx, t, "?hi")
	got := fan.history(ctx, t).Messages
	if len(got) != 3 || got[2].Text != "?hi bob" || got[2].RuleID != "command-hi" || got[2].User != "zaal" {
		t.Fatalf("unexpected history: %+v", got)
	}
}

func TestCommandAPI(t *testing.T) {
	fixtureAddr := freePorts(t, 5)[4]
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	s := startStack(ctx, t, chat.Config{})
	const body = `{"value":"$(user)","private":"hidden"}`
	started := make(chan struct{})
	release := make(chan struct{})
	var calls atomic.Int32
	fixture := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.RequestURI != "/score" {
			t.Error("unexpected request path")
		}
		switch calls.Add(1) {
		case 1:
			close(started)
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			io.WriteString(w, body+" ")
		case 2:
			w.WriteHeader(500)
			io.WriteString(w, body)
		default:
			io.WriteString(w, body)
		}
	}))
	fixture.Listener.Close()
	listener, err := net.Listen("tcp", fixtureAddr)
	if err != nil {
		t.Fatal(err)
	}
	fixture.Listener = listener
	fixture.Start()
	defer fixture.Close()
	s.service.UseFixtureClient(fixture.Client())
	const ch = "chat:alice.hang"
	owner := join(ctx, t, s.gateways[0], account{"Alice", "streamer"}, ch)
	fan := join(ctx, t, s.gateways[0], viewer("bob"), ch)
	update := map[string]any{"commands": map[string]any{"prefix": "!", "lines": "score result $(api:points)", "api": []any{map[string]any{"name": "points", "url": fixture.URL + "/score", "timeoutMs": 3000, "maxBytes": len(body), "field": "value"}}}}
	fan.refused(ctx, t, "chat:commands", update, 403, "owner")
	owner.rpc(ctx, t, "chat:commands", update, nil)
	fan.send(ctx, t, "!score $(query)")
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("no request")
	}
	fan.send(ctx, t, "ordinary message")
	close(release)
	fan.send(ctx, t, "!score")
	fan.send(ctx, t, "!score")
	waitFor(ctx, t, "API reply", func() error {
		got := fan.history(ctx, t).Messages
		if len(got) < 5 {
			return errors.New("waiting for reply")
		}
		if len(got) != 5 || got[4].Text != "result $(user)" || got[4].RuleID != "command-score" {
			t.Fatal("unexpected API reply")
		}
		return nil
	})
}
