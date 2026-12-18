package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/chat"
)

func TestReminder(t *testing.T) {
	mux := http.NewServeMux()
	claimed := false
	mux.HandleFunc("POST /internal/schedule/claim", func(w http.ResponseWriter, r *http.Request) {
		if claimed {
			w.WriteHeader(204)
			return
		}
		claimed = true
		_, _ = w.Write([]byte(`{"broadcast":"alice.hang","id":"abc"}`))
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	sent := 0
	post := func(ctx context.Context, channel, rule, text string) (chat.Message, error) {
		if channel != "chat:alice.hang" || rule != "schedule-abc" || !strings.Contains(text, "Going live soon") {
			t.Errorf("unexpected post %q %q %q", channel, rule, text)
		}
		sent++
		return chat.Message{}, nil
	}
	for range 2 {
		if err := reminder(t.Context(), server.URL, post); err != nil {
			t.Fatal(err)
		}
	}
	if sent != 1 {
		t.Fatalf("got %d posts", sent)
	}
}
