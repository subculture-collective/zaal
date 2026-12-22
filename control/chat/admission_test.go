package chat

import (
	"testing"
	"time"
)

func checkAdmissionResult(t *testing.T, err error, want *refusal) {
	t.Helper()
	if want == nil {
		if err != nil {
			t.Fatalf("unexpected refusal: %v", err)
		}
		return
	}
	if got, ok := err.(*refusal); !ok || *got != *want {
		t.Fatalf("got %#v, want %#v", err, want)
	}
}

func TestValidateSend(t *testing.T) {
	for _, tt := range []struct {
		name, channel, text, id string
		want                    *refusal
	}{
		{"channel before text", "bad", "", "", &refusal{codeBadRequest, "invalid channel"}},
		{"text before sign-in", "chat:a", " ", "", &refusal{codeBadRequest, "invalid text: need 1 to 500 characters on one line"}},
		{"anonymous", "chat:a", "hello", "", &refusal{codeSignIn, "sign in to send messages"}},
		{"watch link", "chat:a", "https://example.org/evidence.html#zaal_watch_example", "u", &refusal{codeBlocked, "keep private watch links out of chat"}},
		{"trimmed", "chat:a", " hello ", "u", nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			stream, text, err := validateSend(tt.channel, tt.text, caller{id: tt.id})
			checkAdmissionResult(t, err, tt.want)
			if err == nil && (stream != "a" || text != "hello") {
				t.Fatalf("got stream %q, text %q", stream, text)
			}
		})
	}
}

func TestFollowerAdmission(t *testing.T) {
	now := time.Unix(100, 0)
	for _, tt := range []struct {
		name          string
		on, following bool
		at            time.Time
		want          string
	}{
		{"off", false, false, now, ""},
		{"follow first", true, false, now, "followers-only chat: follow the channel to chat"},
		{"unknown age", true, true, time.Time{}, ""},
		{"just short", true, true, now.Add(-time.Second + time.Millisecond), "followers-only chat: you can chat in 1s"},
		{"at threshold", true, true, now.Add(-time.Second), ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			err := followerAdmission(tt.on, 1, tt.following, tt.at, now)
			if tt.want == "" {
				checkAdmissionResult(t, err, nil)
			} else if got, ok := err.(*refusal); !ok || got.reason != tt.want {
				t.Fatalf("got %v, want refusal %q", err, tt.want)
			}
		})
	}
}

func TestBlocklistAdmission(t *testing.T) {
	b := blocklist{fold("spam")}
	checkAdmissionResult(t, b.checkSend("SPAM!"), &refusal{codeBlocked, "your message contains a blocked term"})
	checkAdmissionResult(t, b.checkSend("spammer"), nil)
}

func TestScreeningOrder(t *testing.T) {
	rules := screeningRules{Terms: []string{"spam"}, Blocked: "hold", Links: "delete", Capitals: "timeout"}
	for _, tc := range []struct{ text, want string }{
		{"SPAM HTTPS://EXAMPLE.ORG", "hold"},
		{"HTTPS://EXAMPLE.ORG", "delete"},
		{"ABCDEFGHI", ""},
		{"ABCDEFGhij", ""},
		{"ABCDEFGHij!", "timeout"},
		{"ΑΒΓΔΕΖΗΘΙΚ", "timeout"},
		{"spammer", ""},
	} {
		var m matches
		rules.match(tc.text, &m)
		if got := m.action; got != tc.want {
			t.Errorf("match(%q) = %q, want %q", tc.text, got, tc.want)
		}
	}
}

func TestPermittedTerms(t *testing.T) {
	rules := screeningRules{
		Terms:     []string{"shot", "free coins"},
		Permitted: []string{"Moon Shot", "shot", "coins"},
		Blocked:   "hold",
	}
	for _, tc := range []struct{ text, want string }{
		{"free coins", "hold"}, // a permitted word inside a blocked phrase does not excuse it
		{"SHOT!", ""},
		{"moon shot", ""},
	} {
		var m matches
		rules.match(tc.text, &m)
		if got := m.action; got != tc.want {
			t.Errorf("match(%q) = %q, want %q", tc.text, got, tc.want)
		}
	}
	rules.Permitted = []string{"moon shot", "class act"}
	rules.Links = "delete"
	for _, tc := range []struct{ text, want string }{
		{"shot", "hold"},
		{"a moon-shot", ""},
		{"moon shot moon shot", ""},
		{"moon shot, then a shot", "hold"},
		{"class act: free coins", "hold"},
		{"moon shot example.com", "delete"},
	} {
		var m matches
		rules.match(tc.text, &m)
		if got := m.action; got != tc.want {
			t.Errorf("match(%q) = %q, want %q", tc.text, got, tc.want)
		}
	}
}

func TestSpamWindow(t *testing.T) {
	var l spamWindowLog
	r := screeningRules{Rate: spamLimit{1, "hold"}}
	msg := Message{Channel: "chat:a", UserID: "alice", ReceivedAtMS: 1000}
	check := func(want string) {
		t.Helper()
		var m matches
		l.match(r, msg, &m)
		if got := m.action; got != want {
			t.Fatalf("got %s, want %s", got, want)
		}
	}
	check("")
	msg.Channel = "chat:b"
	check("")
	msg.Channel = "chat:a"
	msg.ReceivedAtMS += spamWindow
	check("")
	check("hold")
	msg.UserID = "bob"
	check("")
}
