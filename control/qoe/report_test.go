package qoe

import (
	"bytes"
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
)

// savePlayers stores what five players sent in the last few milliseconds. One
// stays on MoQ, one times out to LL-HLS, one cannot play MoQ, one stalls, falls
// back and returns, and one takes a front-row seat.
func savePlayers(t *testing.T, db *DB) {
	t.Helper()
	ms := func(n int64) *int64 { return &n }
	tier := func(tier, reason string) Event { return Event{Type: "tier", Tier: tier, Reason: reason} }
	timed := func(kind, tier string, n int64) Event { return Event{Type: kind, Tier: tier, Ms: ms(n)} }
	fatal := true
	on := func(transport string, e Event) Event { e.Transport = transport; return e }
	moved := func(tier, transport, cause string) Event {
		return Event{Type: "transport", Tier: tier, Transport: transport, Cause: cause}
	}
	for i, player := range []struct {
		broadcast string
		events    []Event
	}{
		{"a.hang", []Event{
			tier("live", "start"), moved("live", "webtransport", ""), timed("startup", "live", 800),
			{Type: "relay", Tier: "live", From: "eu-1", To: "us-1", Cause: "closed"},
			{Type: "relay", Tier: "live", From: "us-1", Cause: "unreachable"},
			timed("latency", "live", 300), on("webtransport", timed("latency", "live", 400)),
		}},
		{"a.hang", []Event{
			tier("live", "start"), moved("fallback", "ll-hls", "refused"), tier("fallback", "timeout"),
			timed("startup", "fallback", 2000), timed("latency", "fallback", 3000),
		}},
		{"b.hang", []Event{
			tier("fallback", "unsupported"), timed("startup", "fallback", 1000),
			timed("latency", "fallback", 2000), timed("rebuffer", "fallback", 5000),
			{Type: "error", Tier: "fallback", Code: "connection", Fatal: &fatal},
		}},
		{"b.hang", []Event{
			tier("live", "start"), timed("rebuffer", "live", 2000),
			moved("fallback", "ll-hls", "stalls"), tier("fallback", "stalls"),
			moved("live", "websocket", "timeout"), on("websocket", tier("live", "retry")),
		}},
		{"a.hang", []Event{
			tier("live", "start"), moved("live", "webtransport", ""), timed("startup", "live", 600),
			tier("stage", "seat"), timed("latency", "stage", 200),
		}},
	} {
		for j := range player.events {
			player.events[j].T = time.Now().UnixMilli() + int64(j)
		}
		batch := Batch{Session: fmt.Sprintf("%032d", i), Broadcast: player.broadcast, Events: player.events}
		if err := db.Save(context.Background(), batch); err != nil {
			t.Fatal(err)
		}
	}
}

func TestReport(t *testing.T) {
	pool := testPool(t)
	savePlayers(t, NewDB(pool))
	now := time.Now()
	report := func(o ReportOptions) string {
		t.Helper()
		if o.From.IsZero() {
			o.From, o.To = now.Add(-time.Hour), now.Add(time.Minute)
		}
		var out bytes.Buffer
		if err := WriteReport(context.Background(), pool, &out, o); err != nil {
			t.Fatal(err)
		}
		return out.String()
	}

	got := report(ReportOptions{Every: time.Hour})
	// The window's start begins the one interval; it differs from run to run.
	got = strings.ReplaceAll(got, now.Add(-time.Hour).UTC().Format("2006-01-02 15:04"), "START")
	for _, want := range []string{`
Viewers by the tier they ended on, and why they fell back to LL-HLS
broadcast  viewers  MoQ  LL-HLS  Stage  MoQ share  unsupported  timeout  error  stalls  relays full
a.hang     3        1    1       1      33.3%      0            1        0      0       0
b.hang     2        1    1       0      50.0%      1            0        0      1       0
`, `
Viewers by the transport they ended on
broadcast  viewers  WebTransport  WebSocket  LL-HLS  Stage  unknown
a.hang     3        1             0          1       1      0
b.hang     2        0             1          0       0      1

What kept them off a better transport
transport     because  viewers  share  startup p50
WebTransport  -        1        20.0%  0.80
WebSocket     timeout  1        20.0%  -
LL-HLS        refused  1        20.0%  2.00
Stage         -        1        20.0%  0.60
unknown       -        1        20.0%  1.00
`, `
Relays that viewers left
from  to    because      times  viewers
eu-1  us-1  closed       1      1
us-1  -     unreachable  1      1
`, `
Startup, latency and rebuffering, in seconds
broadcast  tier    viewers  startup p50  p95   latency p50  p95   p99   rebuffers  rebuffer ratio  fatal errors  stalls/viewer-hour
a.hang     Stage   1        -            -     0.20         0.20  0.20  0          0.0%            0             0.00
a.hang     MoQ     3        0.70         0.79  0.35         0.40  0.40  0          0.0%            0             0.00
a.hang     LL-HLS  1        2.00         2.00  3.00         3.00  3.00  0          0.0%            0             0.00
b.hang     MoQ     1        -            -     -            -     -     1          100.0%          0             1800.00
b.hang     LL-HLS  2        1.00         1.00  2.00         2.00  2.00  1          50.0%           1             360.00
`, `
Every 1h, in seconds
from (UTC)        tier    viewers  latency p50  p95   startup p50  rebuffer ratio
START  Stage   1        0.20         0.20  -            0.0%
START  MoQ     1        0.35         0.40  0.70         16.7%
START  LL-HLS  2        2.50         2.95  1.50         33.3%

Every 1h, viewers by transport
from (UTC)        viewers  WebTransport  WebSocket  LL-HLS  Stage  unknown
START  5        1             1          1       1      1
`} {
		if !strings.Contains(got, want) {
			t.Errorf("no%s\nin\n%s", want, got)
		}
	}

	// One broadcast.
	got = report(ReportOptions{Broadcast: "b.hang"})
	if !strings.Contains(got, ", b.hang.\n") || strings.Contains(got, "a.hang") || !strings.Contains(got, "\nb.hang     LL-HLS") {
		t.Errorf("b.hang only:\n%s", got)
	}
	if strings.Contains(got, "Relays") {
		t.Errorf("relays that nobody on b.hang left:\n%s", got)
	}
	if strings.Contains(got, "Every") {
		t.Errorf("a table over time without Every:\n%s", got)
	}
	// A name that tries to leave its quotes is only a name, and a window with
	// nothing in it says so.
	for _, o := range []ReportOptions{
		{Broadcast: "'x'' OR true --'"},
		{From: now.Add(-2 * time.Hour), To: now.Add(-time.Hour)},
	} {
		if got := report(o); !strings.HasSuffix(got, "\nNo player sent anything in this window.\n") {
			t.Errorf("%+v:\n%s", o, got)
		}
	}
}

// Measure gives the desk the same figures the report prints.
func TestMeasure(t *testing.T) {
	pool := testPool(t)
	savePlayers(t, NewDB(pool))
	from, to := time.Now().Add(-time.Hour), time.Now().Add(time.Minute)
	got, err := Measure(context.Background(), pool, "b.hang", from, to)
	if err != nil {
		t.Fatal(err)
	}
	if got.Viewers != 2 || got.MoQ != 1 || got.HLS != 1 || got.Stage != 0 || len(got.Tiers) != 2 {
		t.Fatalf("%+v", got)
	}
	hls := got.Tiers[1]
	if hls.Tier != "fallback" || hls.Viewers != 2 || *hls.DelayP50 != 2 || *hls.DelayP95 != 2 || *hls.StallsPerHour != 360 {
		t.Errorf("LL-HLS: %+v", hls)
	}
	if moq := got.Tiers[0]; moq.DelayP50 != nil || *moq.StallsPerHour != 1800 {
		t.Errorf("MoQ: %+v", moq)
	}
	if got, err := Measure(context.Background(), pool, "nobody.hang", from, to); err != nil || got.Viewers != 0 || got.Tiers == nil {
		t.Errorf("nobody: %+v, %v", got, err)
	}
	if _, err := Measure(context.Background(), pool, "", from, to); err == nil {
		t.Error("no broadcast would measure them all")
	}
}

func TestShortDuration(t *testing.T) {
	for d, want := range map[time.Duration]string{
		time.Hour: "1h", 10 * time.Minute: "10m", 90 * time.Minute: "1h30m", 90 * time.Second: "1m30s",
	} {
		if got := shortDuration(d); got != want {
			t.Errorf("%v: %q, want %q", d, got, want)
		}
	}
}

// A player that was told every relay is full is a cause of its own in the report.
func TestReportRelaysFull(t *testing.T) {
	pool := testPool(t)
	now := time.Now()
	batch := Batch{Session: strings.Repeat("a", 32), Broadcast: "c.hang", Events: []Event{
		{T: now.UnixMilli(), Type: "tier", Tier: "live", Reason: "start"},
		{T: now.UnixMilli() + 1, Type: "transport", Tier: "fallback", Transport: "ll-hls", Cause: "full"},
		{T: now.UnixMilli() + 2, Type: "tier", Tier: "fallback", Transport: "ll-hls", Reason: "full"},
	}}
	if err := batch.Check(); err != nil {
		t.Fatal(err)
	}
	if err := NewDB(pool).Save(context.Background(), batch); err != nil {
		t.Fatal(err)
	}
	var out bytes.Buffer
	if err := WriteReport(context.Background(), pool, &out, ReportOptions{From: now.Add(-time.Hour), To: now.Add(time.Minute), Every: time.Hour}); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"stalls  relays full\nc.hang     1        0    1       0      0.0%       0            0        0      0       1\n",
		"LL-HLS     full     1        100.0%",
	} {
		if !strings.Contains(out.String(), want) {
			t.Errorf("no %q in\n%s", want, out.String())
		}
	}
}
