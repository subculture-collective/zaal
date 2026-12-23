package main

import (
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// TestUnitsAgree checks the addresses the production units (deploy/tv) share. The services
// start with a wrong one and only log, so it goes unnoticed.
func TestUnitsAgree(t *testing.T) {
	find := func(file, pattern string) string {
		text, err := os.ReadFile("../../../deploy/tv/" + file)
		if err != nil {
			t.Fatal(err)
		}
		match := regexp.MustCompile("(?m)" + pattern).FindSubmatch(text)
		if match == nil {
			t.Errorf("%s has no line that matches %s", file, pattern)
			return ""
		}
		return string(match[1])
	}
	want := "nats://" + find("nats.conf", `^listen: (\S+)$`)
	for unit, name := range map[string]string{
		"switch-tv-control.service":      "NATS_URL",
		"switch-tv-chat.service":         "NATS_URL",
		"switch-tv-chat-gateway.service": "CENTRIFUGO_BROKER_NATS_URL",
	} {
		if got := find(unit, "^Environment="+name+`=(\S+)$`); got != want {
			t.Errorf("%s: %s = %q, want %q", unit, name, got, want)
		}
	}

	// The mixer's page connects to the chat gateway from its own address.
	mixer := find("switch-tv-mixer.service", `^Environment=MIXER_PAGE_URL=(https?://[^/]+)/`)
	origins := find("switch-tv-chat-gateway.service", `^Environment="CENTRIFUGO_CLIENT_ALLOWED_ORIGINS=([^"]+)"$`)
	if !slices.Contains(strings.Fields(origins), mixer) {
		t.Errorf("the gateway allows %q, not the mixer's page on %q", origins, mixer)
	}
}
