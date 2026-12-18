package chat

import (
	"testing"
	"time"
)

func TestTimerThresholds(t *testing.T) {
	now := time.Unix(1000, 0)
	d := channelTools{Timers: map[string]timerRule{}}
	r := toolRequest{Name: "first", Text: "hello", Seconds: 30, Minimum: 2}
	for _, invalid := range []toolRequest{{Text: "test", Minimum: 1}, {Text: "test", Seconds: 10}} {
		if d.editTimer(invalid, now) == nil {
			t.Fatal("accepted missing timer threshold")
		}
	}
	if err := d.editTimer(r, now); err != nil {
		t.Fatal(err)
	}
	r.Name = "second"
	r.Seconds = 40
	r.Minimum = 4
	if err := d.editTimer(r, now); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		seconds int
		want    string
	}{{1, ""}, {29, ""}, {30, "first"}, {89, ""}, {90, "second"}} {
		if got, _ := d.activity(now.Add(time.Duration(tc.seconds) * time.Second)); got != tc.want {
			t.Fatalf("after %ds got %q, want %q", tc.seconds, got, tc.want)
		}
	}
}

func TestElapsedTimerWaitsForMessages(t *testing.T) {
	now := time.Unix(1000, 0)
	d := channelTools{Timers: map[string]timerRule{"news": {Seconds: 60, Minimum: 2, Due: now}}}
	if name, _ := d.activity(now); name != "" {
		t.Fatal("interval alone released timer")
	}
	if name, _ := d.activity(now.Add(time.Second)); name != "news" {
		t.Fatal("timer did not fire on threshold")
	}
	if name, _ := d.activity(now.Add(2 * time.Minute)); name != "" {
		t.Fatal("activity was not reset")
	}
}

func TestWeeklyLocalTime(t *testing.T) {
	for _, tc := range []struct{ local, next string }{
		{"2026-03-01T10:00", "2026-03-08T15:00:00Z"},
		{"2026-10-25T10:00", "2026-11-01T16:00:00Z"},
		{"2026-03-01T02:30", "2026-03-15T07:30:00Z"},
	} {
		d := channelTools{Timers: map[string]timerRule{}}
		if err := d.editTimer(toolRequest{Action: "weekly", Zone: "America/Chicago", Local: tc.local, Name: "news", Text: "hello"}, time.Unix(0, 0)); err != nil {
			t.Fatal(err)
		}
		due := d.Timers["news"].Due
		if name, _ := d.activity(due); name != "" {
			t.Fatal("activity triggered scheduled timer")
		}
		if name, _, err := d.scheduled(due); err != nil || name != "news" {
			t.Fatal(name, err)
		}
		if got := d.Timers["news"].Due.UTC().Format(time.RFC3339); got != tc.next {
			t.Errorf("after %s got %s, want %s", tc.local, got, tc.next)
		}
	}
}
