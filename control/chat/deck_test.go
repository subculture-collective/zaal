package chat

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestCollectLinks(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/internal/deck/auto/command":
			_, _ = w.Write([]byte(`""`))
		case "/internal/deck/demo/command":
			_, _ = w.Write([]byte(`"!show"`))
		default:
			w.WriteHeader(204)
		}
	}))
	defer server.Close()
	c := NewFollowClient(server.URL)
	for _, tc := range []struct {
		channel, text string
		want          bool
	}{
		{"demo", "!show https://example.com", true},
		{"demo", "!showing https://example.com", false},
		{"demo", "!submit https://example.com", false},
		{"auto", "try HTTP://example.com", true},
		{"off", "!submit https://example.com", false},
		{"auto", "no link", false},
		{"demo", "!QUESTION why?", true},
		{"demo", "!question 123", true},
		{"demo", "!questions why?", false},
		{"demo", "!question", false},
		{"off", "!question why?", false},
	} {
		if c.deckSubmission(t.Context(), tc.channel, tc.text) != tc.want {
			t.Errorf("%+v", tc)
		}
	}
}
