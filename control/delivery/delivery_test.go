package delivery

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
)

const example = `{
  "relays": [
    {"id": "eu-1", "region": "eu", "vendor": "own", "url": "https://eu-1.example", "health_url": "https://eu-1.example/health", "weight": 3},
    {"id": "eu-2", "region": "eu", "vendor": "own", "url": "https://eu-2.example", "health_url": "https://eu-2.example/health"},
    {"id": "us-1", "region": "us", "vendor": "own", "url": "https://us-1.example", "health_url": "https://us-1.example/health"},
    {"id": "other-eu", "region": "eu", "vendor": "other", "url": "https://other.example/{token}", "health_url": "https://other.example/health",
     "publish_token_file": "/no/publish", "viewer_tokens": {"cloudflare_api": "https://api.example/tokens", "api_token_file": "/no/api", "state_file": "/no/state"}}
  ],
  "regions": [{"id": "eu", "countries": ["DE", "FR"]}],
  "default_region": "us"
}`

const onlyVendor = `{
  "relays": [{"id": "other-eu", "region": "eu", "vendor": "other", "url": "https://other.example/{token}",
    "publish_token_file": "/no/publish", "viewer_tokens": {"cloudflare_api": "https://api.example/tokens", "api_token_file": "/no/api", "state_file": "/no/state"}}],
  "default_region": "eu"
}`

func load(t *testing.T, text string) (Config, error) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "delivery.json")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return Load(path)
}

func newBroker(t *testing.T) *Broker {
	t.Helper()
	c, err := load(t, example)
	if err != nil {
		t.Fatal(err)
	}
	b, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	b.random = func(int) int { return 0 }
	b.Client = &http.Client{Transport: &relays{}}
	for _, r := range b.relays {
		if r.tokens != nil {
			r.tokens.api, r.tokens.path = &fakeAPI{}, filepath.Join(t.TempDir(), "state.json")
			r.tokens.state.Current = &viewerToken{ID: "0", Secret: "shared", Created: time.Now(), Expires: time.Now().Add(b.Rotation.Life)}
			r.published = lease{broadcasts: []string{"", "alice.hang"}, until: time.Now().Add(time.Hour)}
		}
	}
	return b
}

func TestLoadRefuses(t *testing.T) {
	for name, tc := range map[string]struct{ old, new, want string }{
		"an unknown field":             {`"weight"`, `"wieght"`, "wieght"},
		"a repeated relay":             {`"eu-2", `, `"eu-1", `, "twice"},
		"a bad ID":                     {`"us-1", `, `"US 1", `, "lower-case"},
		"a relay without a check":      {`"health_url": "https://us-1.example/health"`, `"health_url": ""`, "health_url"},
		"a negative weight":            {`"weight": 3`, `"weight": -1`, "weight"},
		"only another vendor":          {example, onlyVendor, "own"},
		"an unknown default region":    {`"us"` + "\n", `"asia"` + "\n", "asia"},
		"a region without a relay":     {`[{"id": "eu"`, `[{"id": "asia"`, "asia"},
		"a country in lower case":      {`"DE"`, `"de"`, "country"},
		"a country in two regions":     {`"DE", "FR"`, `"DE", "DE"`, "twice"},
		"our relay with a token mark":  {`"https://us-1.example"`, `"https://us-1.example/{token}"`, "other vendors"},
		"our relay with a token file":  {`"us-1", `, `"us-1", "publish_token_file": "x", `, "other vendors"},
		"a vendor without the mark":    {`{token}`, ``, "{token}"},
		"a vendor nobody publishes to": {`"/no/publish"`, `""`, "publish_token_file"},
		"a vendor without an API":      {`"https://api.example/tokens"`, `""`, "cloudflare_api"},
		"a vendor without a state":     {`"/no/state"`, `""`, "state_file"},
		"a capacity nobody reads":      {`"us-1", `, `"us-1", "capacity": {"sessions": 9}, `, "usage_url"},
		"a usage without a capacity":   {`"us-1", `, `"us-1", "usage_url": "http://127.0.0.1/metrics", `, "usage_url"},
		"an empty capacity":            {`"us-1", `, `"us-1", "capacity": {}, "usage_url": "http://127.0.0.1/metrics", `, "above 0"},
		"a negative capacity":          {`"us-1", `, `"us-1", "capacity": {"mbps": 5, "sessions": -1}, "usage_url": "http://127.0.0.1/metrics", `, "above 0"},
		"a vendor with a capacity":     {`"other-eu", `, `"other-eu", "capacity": {"mbps": 5}, "usage_url": "https://other.example/usage", `, "our own"},
		"text after the closing mark":  {`"us"` + "\n}", `"us"` + "\n}{}", "after"},
	} {
		if _, err := load(t, strings.ReplaceAll(example, tc.old, tc.new)); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: %v, want an error about %q", name, err, tc.want)
		}
	}
}

func TestChoose(t *testing.T) {
	german := Viewer{Country: "DE"}
	for name, tc := range map[string]struct {
		down    []string
		drained []string
		viewer  Viewer
		private bool
		want    string
	}{
		"own region":                       {viewer: german, want: "eu-1"},
		"default region":                   {viewer: Viewer{}, want: "us-1"},
		"unmapped country":                 {viewer: Viewer{Country: "T1"}, want: "us-1"},
		"second in the region":             {down: []string{"eu-1"}, viewer: german, want: "eu-2"},
		"another region before a vendor":   {down: []string{"eu-1", "eu-2"}, viewer: german, want: "us-1"},
		"another vendor last":              {down: []string{"eu-1", "eu-2", "us-1"}, viewer: german, want: "other-eu"},
		"private never to another vendor":  {down: []string{"eu-1", "eu-2", "us-1"}, viewer: german, private: true, want: "eu-1"},
		"private leaves another vendor":    {viewer: Viewer{Country: "DE", Relay: "other-eu"}, private: true, want: "eu-1"},
		"private when only others are up":  {viewer: Viewer{Failed: []string{"eu-1", "eu-2", "us-1"}}, private: true, want: "us-1"},
		"all down":                         {down: []string{"eu-1", "eu-2", "us-1", "other-eu"}, viewer: german, want: "eu-1"},
		"all down, on a renewal":           {down: []string{"eu-1", "eu-2", "us-1", "other-eu"}, viewer: Viewer{Country: "DE", Relay: "us-1"}, want: "us-1"},
		"just failed":                      {viewer: Viewer{Country: "DE", Failed: []string{"eu-1"}}, want: "eu-2"},
		"just failed, and on it":           {viewer: Viewer{Country: "DE", Relay: "eu-1", Failed: []string{"eu-1"}}, want: "eu-2"},
		"just failed comes after down":     {down: []string{"us-1"}, viewer: Viewer{Failed: []string{"eu-1", "eu-2", "other-eu"}}, want: "us-1"},
		"all just failed":                  {viewer: Viewer{Country: "DE", Failed: []string{"eu-1", "eu-2", "us-1", "other-eu", "gone"}}, want: "eu-1"},
		"renewal keeps the relay":          {viewer: Viewer{Country: "DE", Relay: "us-1"}, want: "us-1"},
		"renewal keeps the other vendor":   {viewer: Viewer{Country: "DE", Relay: "other-eu"}, want: "other-eu"},
		"renewal leaves an unhealthy one":  {down: []string{"us-1"}, viewer: Viewer{Country: "DE", Relay: "us-1"}, want: "eu-1"},
		"renewal of a relay that is gone":  {viewer: Viewer{Country: "DE", Relay: "gone"}, want: "eu-1"},
		"weight 0 gets no new viewers":     {drained: []string{"eu-1", "eu-2"}, viewer: german, want: "us-1"},
		"weight 0 keeps its viewers":       {drained: []string{"eu-2"}, viewer: Viewer{Country: "DE", Relay: "eu-2"}, want: "eu-2"},
		"weight 0 is better than one down": {down: []string{"us-1", "other-eu"}, drained: []string{"eu-1", "eu-2"}, viewer: Viewer{}, want: "eu-1"},
	} {
		t.Run(name, func(t *testing.T) {
			b := newBroker(t)
			b.Privacy = func(context.Context, string) (bool, error) { return tc.private, nil }
			for _, r := range b.relays {
				for _, id := range tc.down {
					if r.ID == id {
						r.set(false)
					}
				}
				for _, id := range tc.drained {
					if r.ID == id {
						r.Weight = new(0)
					}
				}
			}
			if got := b.Choose(t.Context(), tc.viewer); got.ID != tc.want {
				t.Errorf("got %s, want %s", got.ID, tc.want)
			}
		})
	}
}

// A stream whose privacy cannot be read is treated as private.
func TestPrivacyFailsClosed(t *testing.T) {
	b := newBroker(t)
	b.Privacy = func(_ context.Context, broadcast string) (bool, error) {
		if broadcast != "alice.hang" {
			t.Errorf("asked about %q", broadcast)
		}
		return false, errors.New("no database")
	}
	v := Viewer{Broadcast: "alice.hang", Relay: "other-eu", Failed: []string{"eu-1", "eu-2", "us-1"}}
	if got := b.Choose(t.Context(), v); got.Vendor != Own {
		t.Errorf("sent to %s", got.ID)
	}
	if Privacy(nil).OwnOnly(t.Context(), "alice.hang") {
		t.Error("streams are private with no rule set")
	}
}

func TestWeights(t *testing.T) {
	b := newBroker(t)
	next := 0
	b.random = func(n int) int { next++; return next % n }
	got := map[string]int{}
	for range 400 {
		got[b.Choose(t.Context(), Viewer{Country: "FR"}).ID]++
	}
	if got["eu-1"] != 300 || got["eu-2"] != 100 {
		t.Errorf("weights 3 and 1 gave %v", got)
	}
}

// relays answers the health checks in place of the network, so that the clock in
// a synctest bubble moves on.
type relays struct {
	mu    sync.Mutex
	state map[string]string // by host; "" is up
	asked atomic.Int64
}

func (f *relays) set(host, state string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.state[host] = state
}

func (f *relays) RoundTrip(r *http.Request) (*http.Response, error) {
	f.asked.Add(1)
	f.mu.Lock()
	state := f.state[r.URL.Host]
	f.mu.Unlock()
	res := &http.Response{StatusCode: 200, Body: http.NoBody, Request: r}
	switch state {
	case "refused":
		return nil, errors.New("connection refused")
	case "hangs":
		<-r.Context().Done()
		return nil, r.Context().Err()
	case "503":
		res.StatusCode = 503
	}
	return res, nil
}

func TestHealth(t *testing.T) {
	for _, state := range []string{"refused", "hangs", "503"} {
		t.Run(state, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				b := newBroker(t)
				network := &relays{state: map[string]string{}}
				b.Client = &http.Client{Transport: network}
				ctx, stop := context.WithCancel(t.Context())
				defer stop()
				go b.Run(ctx)
				chosen := func() string { return b.Choose(ctx, Viewer{Country: "DE"}).ID }
				// Reaches the first moment chosen answers want.
				until := func(want string) time.Duration {
					start := time.Now()
					for chosen() != want {
						if time.Since(start) > time.Minute {
							t.Fatalf("still not %s after a minute", want)
						}
						time.Sleep(100 * time.Millisecond)
						synctest.Wait()
					}
					return time.Since(start)
				}

				// Just after a check that passed: the longest a fault goes unseen.
				time.Sleep(checkEvery + time.Millisecond)
				network.set("eu-1.example", state)
				if took := until("eu-2"); took > 30*time.Second {
					t.Errorf("an unhealthy relay got new viewers for %v", took)
				}
				if got := testutil.ToFloat64(relayHealthy.WithLabelValues("eu-1")); got != 0 {
					t.Errorf("switchtv_relay_healthy is %v", got)
				}

				// One good check now and then does not bring it back.
				for range 5 {
					network.set("eu-1.example", "")
					time.Sleep(2 * checkEvery)
					network.set("eu-1.example", state)
					time.Sleep(2 * checkEvery)
					synctest.Wait()
					if got := chosen(); got != "eu-2" {
						t.Fatalf("a relay that comes and goes got a viewer: %s", got)
					}
				}

				network.set("eu-1.example", "")
				if took := until("eu-1"); took < (passesUp-1)*checkEvery {
					t.Errorf("came back after only %v", took)
				}

				// Fewer failures than it takes do not remove it.
				network.set("eu-1.example", state)
				time.Sleep((failuresDown - 1) * checkEvery)
				network.set("eu-1.example", "")
				time.Sleep(checkEvery)
				synctest.Wait()
				if got := chosen(); got != "eu-1" {
					t.Errorf("a short fault moved viewers to %s", got)
				}
			})
		})
	}
}

// A region that dies, before the regular checks see it: who reports a lost relay does not get
// another dead one, whether the dead refuse connections or say nothing.
func TestReportOfALostRelay(t *testing.T) {
	for _, state := range []string{"refused", "hangs", "503"} {
		t.Run(state, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				b := newBroker(t)
				network := &relays{state: map[string]string{}}
				b.Client = &http.Client{Transport: network}
				ctx, stop := context.WithCancel(t.Context())
				defer stop()
				go b.Run(ctx)
				expect := func(when string, v Viewer, want string) time.Duration {
					t.Helper()
					v.Country = "DE"
					start := time.Now()
					if got := b.Choose(ctx, v).ID; got != want {
						t.Errorf("%s: sent to %s, want %s", when, got, want)
					}
					return time.Since(start)
				}
				lost := Viewer{Failed: []string{"eu-1"}}
				time.Sleep(checkEvery + time.Millisecond)

				// One dead relay leaves its region as it was.
				network.set("eu-1.example", state)
				if took := expect("one relay is dead", lost, "eu-2"); took > 0 {
					t.Errorf("waited %v for a relay that answers", took)
				}
				time.Sleep(recheckEvery)

				network.set("eu-2.example", state)
				if took := expect("the region is dead", lost, "us-1"); took > recheckTimeout {
					t.Errorf("waited %v", took)
				}
				if took := expect("the next report", lost, "us-1"); took > 0 {
					t.Errorf("waited %v for what is known", took)
				}
				expect("a new viewer", Viewer{}, "us-1")
				expect("a renewal", Viewer{Relay: "eu-2"}, "eu-2")

				// Any check that passes ends it.
				network.set("eu-2.example", "")
				time.Sleep(checkEvery + time.Millisecond)
				synctest.Wait()
				expect("it answers again", lost, "eu-2")
				time.Sleep(recheckTimeout) // for the check of eu-1
				synctest.Wait()
			})
		})
	}
}

// Anyone can report a relay. False reports move nobody, and cost each relay of the region one
// check a second.
func TestFalseReports(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := newBroker(t)
		network := &relays{}
		b.Client = &http.Client{Transport: network}
		for range 100 {
			for range 100 {
				b.Choose(t.Context(), Viewer{Failed: []string{"eu-1", "eu-2", "gone"}})
			}
			if got := b.Choose(t.Context(), Viewer{Country: "DE"}).ID; got != "eu-1" {
				t.Fatalf("a new viewer was sent to %s", got)
			}
			if got := b.Choose(t.Context(), Viewer{Country: "DE", Relay: "eu-2"}).ID; got != "eu-2" {
				t.Fatalf("a renewal was sent to %s", got)
			}
			time.Sleep(100 * time.Millisecond)
		}
		synctest.Wait()
		// Three relays in the region, in 10 s.
		if got := network.asked.Load(); got > 30 {
			t.Errorf("%d checks", got)
		}
	})
}

// A relay that is down when controld starts is out after the first check.
func TestDownAtStart(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := newBroker(t)
		b.Client = &http.Client{Transport: &relays{state: map[string]string{"eu-1.example": "refused"}}}
		ctx, stop := context.WithCancel(t.Context())
		defer stop()
		go b.Run(ctx)
		synctest.Wait()
		if got := b.Choose(ctx, Viewer{Country: "DE"}); got.ID != "eu-2" {
			t.Errorf("sent to %s", got.ID)
		}
	})
}
