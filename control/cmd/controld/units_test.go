package main

import (
	"os"
	"regexp"
	"testing"
)

// TestUnitsShareTheBus checks that every production unit that uses NATS names the address
// deploy/tv/nats.conf listens on. controld starts without it and only logs, so a missing one
// goes unnoticed.
func TestUnitsShareTheBus(t *testing.T) {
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
}
