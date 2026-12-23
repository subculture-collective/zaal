package delivery

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
)

// metricsPage is what moq-relay prints, cut down.
func metricsPage(sessions int, bytes int64) string {
	return fmt.Sprintf(`# HELP moq_relay_wire_tx_bytes Transport bytes sent.
# TYPE moq_relay_wire_tx_bytes counter
moq_relay_wire_tx_bytes_total{tier=""} %d
moq_relay_wire_tx_bytes_total{tier="internal"} 1000
moq_relay_wire_rx_bytes_total{tier=""} 99
# TYPE moq_relay_sessions_connected gauge
moq_relay_sessions_connected{tier="",state="idle"} 1
moq_relay_sessions_connected{tier="",state="active"} %d
moq_relay_sessions_refused_total{reason="forbidden"} 7
# EOF
`, bytes, sessions-1)
}

// limited gives the relays named in capacities one, and nothing else.
func limited(t *testing.T, capacities map[string]Capacity) *Broker {
	t.Helper()
	b := newBroker(t)
	for _, r := range b.relays {
		if c, ok := capacities[r.ID]; ok {
			r.Capacity, r.UsageURL = &c, "http://"+r.ID+".example/metrics"
			r.usage = newUsage(r.Relay)
		}
	}
	return b
}

func (b *Broker) relay(id string) *relay {
	for _, r := range b.relays {
		if r.ID == id {
			return r
		}
	}
	panic(id)
}

// fill makes the named relays full.
func (b *Broker) fill(ids ...string) {
	for _, id := range ids {
		b.relay(id).usage.observe(reading{at: time.Now(), sessions: 1000}, nil)
	}
}

var small = map[string]Capacity{"eu-1": {Sessions: 10}, "eu-2": {Sessions: 10}, "us-1": {Sessions: 10}}

func TestChooseWithCapacity(t *testing.T) {
	german := Viewer{Broadcast: "alice.hang", Country: "DE", HLS: true}
	on := func(relay string) Viewer { v := german; v.Relay = relay; return v }
	slow := func(relay string) Viewer { v := on(relay); v.Slow = true; return v }
	lost := func(relay string) Viewer { v := on(relay); v.Failed = []string{relay}; return v }
	for name, tc := range map[string]struct {
		full, down, drained []string
		viewer              Viewer
		private             bool
		want                string
		retry               bool
	}{
		"room everywhere":                       {viewer: german, want: "eu-1"},
		"another in the region":                 {full: []string{"eu-1"}, viewer: german, want: "eu-2"},
		"another vendor before a full one":      {full: []string{"eu-1", "eu-2", "us-1"}, viewer: german, want: "other-eu"},
		"another region, for a private stream":  {full: []string{"eu-1", "eu-2"}, viewer: german, private: true, want: "us-1"},
		"all of ours, for a private stream":     {full: []string{"eu-1", "eu-2", "us-1"}, viewer: german, private: true, want: "eu-1", retry: true},
		"a drained one with room":               {full: []string{"eu-1", "us-1"}, drained: []string{"eu-2"}, viewer: german, private: true, want: "eu-2"},
		"one that is down is no room":           {full: []string{"eu-1", "eu-2"}, down: []string{"us-1"}, viewer: german, private: true, want: "eu-1", retry: true},
		"no LL-HLS to go to":                    {full: []string{"eu-1", "eu-2", "us-1"}, viewer: Viewer{Country: "DE"}, private: true, want: "eu-1"},
		"asking for LL-HLS only":                {full: []string{"eu-1", "eu-2", "us-1"}, viewer: Viewer{Country: "DE", HLS: true, HLSOnly: true}, private: true, want: "eu-1"},
		"on a full one":                         {full: []string{"eu-1"}, viewer: on("eu-1"), want: "eu-1"},
		"on a full one, and all are":            {full: []string{"eu-1", "eu-2", "us-1"}, viewer: on("us-1"), private: true, want: "us-1"},
		"on one that is down, the rest full":    {full: []string{"eu-2", "us-1"}, down: []string{"eu-1"}, viewer: on("eu-1"), private: true, want: "eu-1"},
		"on one that is down, one with room":    {full: []string{"eu-2"}, down: []string{"eu-1"}, viewer: on("eu-1"), private: true, want: "us-1"},
		"on a slow one":                         {viewer: slow("eu-1"), want: "eu-2"},
		"on a slow one that is full too":        {full: []string{"eu-1"}, viewer: slow("eu-1"), want: "eu-2"},
		"on a slow one, room elsewhere":         {full: []string{"eu-2"}, viewer: slow("eu-1"), private: true, want: "us-1"},
		"on a slow one, the rest full":          {full: []string{"eu-2", "us-1"}, viewer: slow("eu-1"), private: true, want: "eu-1"},
		"on a slow one, the rest down":          {down: []string{"eu-2", "us-1"}, viewer: slow("eu-1"), private: true, want: "eu-1"},
		"on a slow one, the rest drained":       {drained: []string{"eu-2", "us-1"}, viewer: slow("eu-1"), private: true, want: "eu-1"},
		"on a slow one that is down":            {down: []string{"eu-1"}, viewer: slow("eu-1"), want: "eu-2"},
		"slow, and on none":                     {viewer: slow(""), want: "eu-1"},
		"slow, and on one that is gone":         {viewer: slow("gone"), want: "eu-1"},
		"just lost, the rest full":              {full: []string{"eu-2", "us-1"}, viewer: lost("eu-1"), private: true, want: "eu-2", retry: true},
		"just lost a full one, another is free": {full: []string{"eu-1", "eu-2"}, viewer: lost("eu-1"), private: true, want: "us-1"},
	} {
		t.Run(name, func(t *testing.T) {
			b := limited(t, small)
			b.Privacy = func(context.Context, string) (bool, error) { return tc.private, nil }
			b.fill(tc.full...)
			for _, id := range tc.down {
				b.relay(id).set(false)
			}
			for _, id := range tc.drained {
				b.relay(id).Weight = new(0)
			}
			got := b.Choose(t.Context(), tc.viewer)
			if got.ID != tc.want || (got.RetryMoQ > 0) != tc.retry {
				t.Errorf("got %s, retry in %v; want %s, a retry: %t", got.ID, got.RetryMoQ, tc.want, tc.retry)
			}
			if tc.retry && (got.RetryMoQ < retryMoQ || got.RetryMoQ >= 2*retryMoQ) {
				t.Errorf("retry in %v", got.RetryMoQ)
			}
		})
	}
}

// Readings come every 2 s; what happens between them is counted here.
func TestSessionsLoad(t *testing.T) {
	b := limited(t, map[string]Capacity{"us-1": {Sessions: 10}})
	u := b.relay("us-1").usage
	at := time.Now()
	read := func(sessions int) {
		at = at.Add(usageEvery)
		u.observe(reading{at: at, sessions: float64(sessions)}, nil)
	}
	send := func(v Viewer) bool {
		v.HLS = true
		b.Privacy = func(context.Context, string) (bool, error) { return true, nil }
		b.relay("eu-1").set(false)
		b.relay("eu-2").set(false)
		return b.Choose(t.Context(), v).RetryMoQ == 0
	}

	read(7)
	// Three fit, however fast they come. Those who only renew or want LL-HLS take
	// no place.
	send(Viewer{Relay: "us-1"})
	send(Viewer{HLSOnly: true})
	for i := range 3 {
		if !send(Viewer{}) {
			t.Fatalf("viewer %d was refused", i)
		}
	}
	if send(Viewer{}) {
		t.Fatal("an eleventh viewer was let in between two readings")
	}
	// None of them has connected yet, and then all have.
	read(7)
	if send(Viewer{}) {
		t.Error("the viewers on their way were forgotten")
	}
	read(10)
	// One leaves: still at 9 of 10, and no more than that opens it.
	read(9)
	read(10)
	if send(Viewer{}) {
		t.Error("full at 10 of 10, and open")
	}
	read(9)
	if !send(Viewer{}) || send(Viewer{}) {
		t.Error("at 9 of 10 there is room for one")
	}
	if !send(Viewer{Relay: "us-1"}) {
		t.Error("a renewal was refused")
	}
}

func TestBandwidthLoad(t *testing.T) {
	b := limited(t, map[string]Capacity{"us-1": {Mbps: 100, Sessions: 1000}})
	u := b.relay("us-1").usage
	at, sent := time.Now(), 0.0
	read := func(mbps float64) {
		at = at.Add(usageEvery)
		sent += mbps * 1e6 / 8 * usageEvery.Seconds()
		u.observe(reading{at: at, sessions: 5, bytes: sent}, nil)
	}
	expect := func(when string, load float64, full bool) {
		t.Helper()
		if got := testutil.ToFloat64(relayLoad.WithLabelValues("us-1")); got < load-0.001 || got > load+0.001 {
			t.Errorf("%s: load %v, want %v", when, got, load)
		}
		if u.isFull() != full || testutil.ToFloat64(relayFull.WithLabelValues("us-1")) == 1 != full {
			t.Errorf("%s: full is %t", when, u.isFull())
		}
	}
	read(50)
	expect("one reading gives no rate", 0.005, false)
	read(50)
	read(50)
	expect("steady", 0.5, false)
	for range 5 {
		u.hand()
	}
	expect("five on their way", 0.7, false)
	read(70)
	expect("half of them in the rate", 0.8, false)
	read(70)
	expect("still counted", 0.9, false)
	read(70)
	expect("all of them in it", 0.7, false)
	read(130)
	expect("over", 1, true)
	read(60)
	expect("a moment's dip", 0.95, true)
	read(60)
	expect("down", 0.6, false)
	sent = 0
	read(60)
	expect("the relay restarted", 0.005, false)
	read(60)
	expect("and is back", 0.6, false)
}

// A relay whose usage cannot be read is not full: that would send everyone to
// LL-HLS because of one broken page.
func TestUnreadableUsage(t *testing.T) {
	for name, answer := range map[string]func() (int, string, error){
		"refused":      func() (int, string, error) { return 0, "", errors.New("connection refused") },
		"unauthorized": func() (int, string, error) { return 401, "", nil },
		"another page": func() (int, string, error) { return 200, "<html>", nil },
		"half a page":  func() (int, string, error) { return 200, strings.TrimSuffix(metricsPage(50, 0), "# EOF\n"), nil },
		"no number": func() (int, string, error) {
			return 200, "moq_relay_sessions_connected{state=\"idle\"} many\n# EOF\n", nil
		},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				b := limited(t, map[string]Capacity{"eu-1": {Sessions: 10}})
				b.Client = &http.Client{Transport: &relays{state: map[string]string{}}}
				var broken atomic.Bool
				b.UsageClient = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
					status, page, err := 200, metricsPage(10, 0), error(nil)
					if broken.Load() {
						status, page, err = answer()
					}
					if err != nil {
						return nil, err
					}
					return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(page)), Request: r}, nil
				})}
				ctx, stop := context.WithCancel(t.Context())
				defer stop()
				go b.Run(ctx)
				expect := func(when, want string) {
					t.Helper()
					synctest.Wait()
					if got := b.Choose(ctx, Viewer{Country: "DE"}).ID; got != want {
						t.Errorf("%s: sent to %s, want %s", when, got, want)
					}
				}
				expect("full from the first reading", "eu-2")
				time.Sleep(time.Millisecond)
				broken.Store(true)
				time.Sleep((usageFailures - 1) * usageEvery)
				expect("the last reading holds for a moment", "eu-2")
				time.Sleep(usageEvery)
				expect("then it counts as having room", "eu-1")
				if relayLoad.DeleteLabelValues("eu-1") {
					t.Error("a load nobody knows is reported")
				}
				broken.Store(false)
				time.Sleep(usageEvery)
				expect("read again", "eu-2")
			})
		})
	}
}

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// The token goes to a relay on another machine only, and is for that relay.
func TestUsageToken(t *testing.T) {
	b := newBroker(t)
	b.UsageToken = func(host string) string { return "for " + host }
	var got string
	b.UsageClient = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
		got = r.Header.Get("Authorization")
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(metricsPage(3, 500))), Request: r}, nil
	})}
	for address, want := range map[string]string{
		"http://127.0.0.1:9101/metrics": "", "https://eu.example:8443/usage": "Bearer for eu.example",
	} {
		now, err := b.readUsage(t.Context(), address)
		if err != nil || now.sessions != 3 || now.bytes != 1500 {
			t.Errorf("read %+v, %v", now, err)
		}
		if got != want {
			t.Errorf("%s got token %q, want %q", address, got, want)
		}
	}
}

func TestCopyUsage(t *testing.T) {
	var out strings.Builder
	if err := CopyUsage(&out, strings.NewReader(metricsPage(3, 500))); err != nil {
		t.Fatal(err)
	}
	want := `moq_relay_wire_tx_bytes_total{tier=""} 500
moq_relay_wire_tx_bytes_total{tier="internal"} 1000
moq_relay_sessions_connected{tier="",state="idle"} 1
moq_relay_sessions_connected{tier="",state="active"} 2
# EOF
`
	if out.String() != want {
		t.Errorf("got %s", out.String())
	}
}

// A crowd on a slow relay moves to the next one a few at a time, and only while that has room.
func TestLeavingASlowRelay(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := limited(t, map[string]Capacity{"eu-1": {Sessions: 5000}, "eu-2": {Sessions: 1000}})
		b.Privacy = func(context.Context, string) (bool, error) { return true, nil }
		b.relay("us-1").set(false)
		sessions := map[string]float64{"eu-1": 3000}
		read := func() {
			for id, n := range sessions {
				b.relay(id).usage.observe(reading{at: time.Now(), sessions: n}, nil)
			}
		}
		read()
		// Everyone on eu-1 asks in every second.
		second := func() (left int) {
			for range 3000 {
				if b.Choose(t.Context(), Viewer{Country: "DE", Relay: "eu-1", Slow: true, HLS: true}).ID == "eu-2" {
					left++
				}
			}
			time.Sleep(time.Second)
			return left
		}
		counted := testutil.ToFloat64(relaySessions.WithLabelValues("eu-2", "slow"))
		if got := second(); got != 30 {
			t.Errorf("%d of 3000 left in the first second", got)
		}
		if got := second(); got != 30 {
			t.Errorf("%d of 3000 left in the next", got)
		}
		if got := testutil.ToFloat64(relaySessions.WithLabelValues("eu-2", "slow")) - counted; got != 60 {
			t.Errorf("%v counted as slow", got)
		}

		sessions["eu-2"] = 990
		read()
		if got := second(); got != 10 {
			t.Errorf("%d went to a relay with room for 10", got)
		}

		// Nothing says how many it has.
		sessions["eu-2"] = 0
		read()
		for range usageFailures {
			b.relay("eu-1").usage.observe(reading{}, errors.New("no answer"))
		}
		if got := second(); got != leaveLeast {
			t.Errorf("%d left a relay of unknown size", got)
		}
	})
}
