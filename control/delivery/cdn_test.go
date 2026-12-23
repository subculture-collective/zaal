package delivery

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"github.com/prometheus/client_golang/prometheus/testutil"
)

const cdnExample = `{
  "cdns": [
    {"id": "one", "vendor": "one", "url": "https://one.example/{token}/{broadcast}/index.m3u8", "weight": 3},
    {"id": "two", "vendor": "two", "url": "https://two.example/{token}/{broadcast}/index.m3u8"},
    {"id": "edge", "vendor": "own", "url": "https://edge.example/{token}/{broadcast}/index.m3u8", "weight": 0}
  ],
  "cdn_check": {"broadcast": "check.hang", "max_error_percent": 20}
}`

// newCDNBroker returns a broker for text, whose CDNs network answers for.
func newCDNBroker(t *testing.T, text string, network http.RoundTripper) *Broker {
	t.Helper()
	c, err := load(t, text)
	if err != nil {
		t.Fatal(err)
	}
	b, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	b.random = func(int) int { return 0 }
	b.CDNClient = &http.Client{Transport: network}
	b.PlaylistURL = func(template, broadcast string) string {
		return strings.NewReplacer("{token}", "TOKEN", "{broadcast}", broadcast).Replace(template)
	}
	return b
}

func TestLoadCDNs(t *testing.T) {
	c, err := load(t, cdnExample)
	if err != nil {
		t.Fatal(err)
	}
	if got := c.cdnCheck(); got.Broadcast != "check.hang" || got.MaxErrorPercent != 20 {
		t.Errorf("cdn_check %+v", got)
	}
	c.CDNCheck = nil
	if got := c.cdnCheck(); got.Broadcast != DefaultCheckBroadcast || got.MaxErrorPercent != DefaultMaxErrorPercent {
		t.Errorf("without cdn_check: %+v", got)
	}
	// With CDNs alone every viewer gets RELAY_URL, and with relays alone HLS_URL.
	b, err := New(c)
	if err != nil {
		t.Fatal(err)
	}
	if got := b.Choose(t.Context(), Viewer{}); got.ID != "" {
		t.Errorf("a relay out of nowhere: %+v", got)
	}
	if got := newBroker(t).ChooseCDN(t.Context(), Viewer{}); got.ID != "" {
		t.Errorf("a CDN out of nowhere: %+v", got)
	}
	if _, err := load(t, strings.Replace(example, "{", cdnExample[:strings.LastIndex(cdnExample, "\n}")]+",", 1)); err != nil {
		t.Errorf("relays and CDNs together: %v", err)
	}

	for name, tc := range map[string]struct{ old, new, want string }{
		"nothing listed":              {cdnExample, `{}`, "relay"},
		"an unknown field":            {`"weight"`, `"wieght"`, "wieght"},
		"a repeated CDN":              {`"two", "v`, `"one", "v`, "twice"},
		"a bad ID":                    {`"two", "v`, `"Two", "v`, "lower-case"},
		"a CDN without a vendor":      {`"vendor": "two", `, ``, "vendor"},
		"a path":                      {`https://two.example`, ``, "http"},
		"no place for the broadcast":  {`two.example/{token}/{broadcast}`, `two.example/{token}`, "broadcast"},
		"a negative weight":           {`"weight": 3`, `"weight": -1`, "weight"},
		"only other vendors":          {`"own"`, `"other"`, "own"},
		"a threshold that is noise":   {`: 20`, `: 1`, "max_error_percent"},
		"a threshold that is too lax": {`: 20`, `: 90`, "max_error_percent"},
		"a region without relays":     {`"cdn_check"`, `"default_region": "eu", "cdn_check"`, "relay"},
		"a check of nothing":          {`"cdns"`, `"cdn_check": {}, "cdns": [], "relays"`, ""},
	} {
		if _, err := load(t, strings.ReplaceAll(cdnExample, tc.old, tc.new)); err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s: %v, want an error about %q", name, err, tc.want)
		}
	}
}

func TestChooseCDN(t *testing.T) {
	all := map[string]int64{"one": 100, "two": 100, "edge": 100}
	for name, tc := range map[string]struct {
		errors  map[string]int64 // of the CDNs that are out, in percent
		drained string
		viewer  Viewer
		private bool
		want    string
	}{
		"new":                               {want: "one"},
		"one is out":                        {errors: map[string]int64{"one": 30}, want: "two"},
		"weight 0 when the others are out":  {errors: map[string]int64{"one": 30, "two": 100}, want: "edge"},
		"renewal stays":                     {viewer: Viewer{CDN: "two"}, want: "two"},
		"renewal leaves one that is out":    {errors: map[string]int64{"two": 30}, viewer: Viewer{CDN: "two"}, want: "one"},
		"renewal leaves one being drained":  {drained: "two", viewer: Viewer{CDN: "two"}, want: "one"},
		"renewal of a CDN that is gone":     {viewer: Viewer{CDN: "gone"}, want: "one"},
		"renewal stays when all are out":    {errors: all, viewer: Viewer{CDN: "two"}, want: "two"},
		"just lost":                         {viewer: Viewer{FailedCDNs: []string{"one"}}, want: "two"},
		"just lost, and on it":              {viewer: Viewer{CDN: "one", FailedCDNs: []string{"one"}}, want: "two"},
		"just lost comes after out":         {errors: map[string]int64{"two": 30, "edge": 30}, viewer: Viewer{FailedCDNs: []string{"one"}}, want: "two"},
		"all just lost":                     {viewer: Viewer{FailedCDNs: []string{"one", "two", "edge", "gone"}}, want: "one"},
		"all out: the fewest errors":        {errors: map[string]int64{"one": 100, "two": 30, "edge": 25}, want: "two"},
		"all out alike: by weight":          {errors: map[string]int64{"one": 100, "two": 95, "edge": 95}, want: "one"},
		"private":                           {private: true, want: "edge"},
		"private and ours is out":           {private: true, errors: map[string]int64{"edge": 100}, want: "edge"},
		"private and ours was just lost":    {private: true, viewer: Viewer{FailedCDNs: []string{"edge"}}, want: "edge"},
		"private leaves another vendor":     {private: true, viewer: Viewer{CDN: "one"}, want: "edge"},
		"a relay's ID is not a CDN's":       {viewer: Viewer{Relay: "two", Failed: []string{"one"}}, want: "one"},
		"weight 0 on a new viewer who asks": {viewer: Viewer{CDN: "edge"}, want: "one"},
	} {
		t.Run(name, func(t *testing.T) {
			b := newCDNBroker(t, cdnExample, nil)
			b.Privacy = func(context.Context, string) (bool, error) { return tc.private, nil }
			for _, c := range b.cdns {
				if percent, out := tc.errors[c.ID]; out {
					c.set(false)
					c.percent.Store(percent)
				}
				if c.ID == tc.drained {
					c.Weight = new(0)
				}
			}
			if got := b.ChooseCDN(t.Context(), tc.viewer); got.ID != tc.want {
				t.Errorf("got %s, want %s", got.ID, tc.want)
			}
		})
	}
	b := newCDNBroker(t, cdnExample, nil)
	b.Privacy = func(context.Context, string) (bool, error) { return false, errors.New("no database") }
	if got := b.ChooseCDN(t.Context(), Viewer{}); got.ID != "edge" {
		t.Errorf("a stream whose privacy cannot be read went to %s", got.ID)
	}
}

func TestCDNWeights(t *testing.T) {
	b := newCDNBroker(t, cdnExample, nil)
	next := 0
	b.random = func(n int) int { next++; return next % n }
	got := map[string]int{}
	for range 400 {
		got[b.ChooseCDN(t.Context(), Viewer{}).ID]++
	}
	if got["one"] != 300 || got["two"] != 100 {
		t.Errorf("weights 3, 1 and 0 gave %v", got)
	}
}

// cdns answers for a live stream on every CDN, in place of the network, so that
// the clock in a synctest bubble moves on.
type cdns struct {
	mu       sync.Mutex
	state    map[string]string // by host; "" works
	requests []string
	turn     map[string]int
}

func (f *cdns) set(state string, hosts ...string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, host := range hosts {
		f.state[host+".example"] = state
	}
}

func (f *cdns) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	state := f.state[r.URL.Host]
	f.requests = append(f.requests, r.URL.String())
	if f.turn == nil {
		f.turn = map[string]int{}
	}
	f.turn[r.URL.Host]++
	turn := f.turn[r.URL.Host]
	f.mu.Unlock()
	answer := func(status int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
	}
	file := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	switch state {
	case "refuses":
		return nil, errors.New("connection refused")
	case "hangs":
		<-r.Context().Done()
		return nil, r.Context().Err()
	case "503":
		return answer(503, "")
	case "a third fails":
		if turn%3 == 0 {
			return answer(503, "")
		}
	case "one page":
		return answer(200, "<!doctype html>")
	case "no parts":
		if strings.HasSuffix(file, ".mp4") {
			return answer(403, "")
		}
	case "404":
		return answer(404, "")
	}
	switch file {
	case "index.m3u8":
		return answer(200, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=9\nsource/video.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1\n360p/video.m3u8\n")
	case "video.m3u8":
		return answer(200, "#EXTM3U\n#EXTINF:1,\nseg1.mp4\n#EXT-X-PART:DURATION=0.3,URI=\"part4.mp4\"\n#EXT-X-PART:DURATION=0.3,URI=\"part5.mp4\"\n#EXT-X-PRELOAD-HINT:TYPE=PART,URI=\"part6.mp4\"\n")
	}
	return answer(200, "part")
}

// cdnBubble runs the checks of a broker with two CDNs in a bubble.
func cdnBubble(t *testing.T, network *cdns, limit int, test func(t *testing.T, chosen func() string)) {
	synctest.Test(t, func(t *testing.T) {
		b := newCDNBroker(t, fmt.Sprintf(`{"cdn_check": {"max_error_percent": %d}, "cdns": [
			{"id": "one", "vendor": "one", "url": "https://one.example/{token}/{broadcast}/index.m3u8"},
			{"id": "two", "vendor": "own", "url": "https://two.example/{token}/{broadcast}/index.m3u8"}]}`, limit), network)
		ctx, stop := context.WithCancel(t.Context())
		defer stop()
		go b.Run(ctx)
		synctest.Wait()
		test(t, func() string { synctest.Wait(); return b.ChooseCDN(ctx, Viewer{}).ID })
	})
}

// until reaches the first moment chosen answers want, and says how long it took.
func until(t *testing.T, chosen func() string, want string, limit time.Duration) time.Duration {
	t.Helper()
	start := time.Now()
	for chosen() != want {
		if time.Since(start) > limit {
			t.Fatalf("still not %s after %v", want, limit)
		}
		time.Sleep(100 * time.Millisecond)
	}
	return time.Since(start)
}

// The issue's limit: a CDN that fails gets no new viewers after 60 s.
func TestFailingCDN(t *testing.T) {
	for _, state := range []string{"refuses", "hangs", "503", "a third fails", "one page", "no parts", "404"} {
		t.Run(state, func(t *testing.T) {
			network := &cdns{state: map[string]string{}}
			cdnBubble(t, network, DefaultMaxErrorPercent, func(t *testing.T, chosen func() string) {
				// Long enough for a window full of good checks, and just after one of them:
				// the longest a fault can go unseen.
				time.Sleep(time.Minute + time.Millisecond)
				if got := chosen(); got != "one" {
					t.Fatalf("sent to %s while all is well", got)
				}
				network.set(state, "one")
				took := until(t, chosen, "two", time.Minute)
				t.Logf("out after %v", took)
				if got := testutil.ToFloat64(cdnHealthy.WithLabelValues("one")); got != 0 {
					t.Errorf("switchtv_cdn_healthy is %v", got)
				}
				if got := testutil.ToFloat64(cdnErrors.WithLabelValues("one")); got <= 0.1 {
					t.Errorf("switchtv_cdn_check_error_ratio is %v", got)
				}

				// A good spell shorter than the wait does not bring it back.
				for range 3 {
					network.set("", "one")
					time.Sleep(cdnCalm)
					network.set(state, "one")
					time.Sleep(cdnWindow / 2)
					if got := chosen(); got != "two" {
						t.Fatalf("a CDN that comes and goes got a viewer: %s", got)
					}
				}

				network.set("", "one")
				took = until(t, chosen, "one", 2*time.Minute)
				t.Logf("back after %v", took)
				if took < cdnCalm {
					t.Errorf("back after only %v", took)
				}
			})
		})
	}
}

// Whatever the threshold, a CDN that fails altogether is out in time.
func TestDeadCDNAtTheHighestThreshold(t *testing.T) {
	for _, state := range []string{"refuses", "hangs"} {
		network := &cdns{state: map[string]string{}}
		cdnBubble(t, network, maxMaxErrorPercent, func(t *testing.T, chosen func() string) {
			time.Sleep(time.Minute + time.Millisecond)
			network.set(state, "one")
			if took := until(t, chosen, "two", time.Minute); took > cdnWindow+cdnCheckTimeout {
				t.Errorf("%s: out after %v", state, took)
			} else {
				t.Logf("%s: out after %v", state, took)
			}
		})
	}
}

// A failure of what all CDNs share, or a stream that is off, moves nobody.
func TestCDNsFailTogether(t *testing.T) {
	network := &cdns{state: map[string]string{}}
	cdnBubble(t, network, DefaultMaxErrorPercent, func(t *testing.T, chosen func() string) {
		time.Sleep(time.Minute)
		// Not live anywhere, and for longer than any window.
		network.set("404", "one", "two")
		time.Sleep(5 * time.Minute)
		for _, id := range []string{"one", "two"} {
			chosen()
			if testutil.ToFloat64(cdnHealthy.WithLabelValues(id)) != 1 {
				t.Errorf("%s is out because the stream is not live", id)
			}
		}
		// It can still be seen to fail then.
		network.set("503", "one")
		until(t, chosen, "two", time.Minute)
		network.set("404", "one")
		until(t, chosen, "one", 2*time.Minute)

		// The origin is down: both are out, and each keeps its share.
		network.set("503", "one", "two")
		time.Sleep(time.Minute)
		if got := chosen(); got != "one" {
			t.Errorf("sent to %s with every CDN out", got)
		}
		// One of them gets better before the other.
		network.set("", "two")
		until(t, chosen, "two", time.Minute)
	})
}

// A CDN that is down when controld starts is out after the first check.
func TestCDNDownAtStart(t *testing.T) {
	cdnBubble(t, &cdns{state: map[string]string{"one.example": "refuses"}}, DefaultMaxErrorPercent, func(t *testing.T, chosen func() string) {
		if got := chosen(); got != "two" {
			t.Errorf("sent to %s", got)
		}
	})
}

// The check plays the stream, and stays on the CDN's host.
func TestPlayStream(t *testing.T) {
	network := &cdns{state: map[string]string{}}
	b := newCDNBroker(t, cdnExample, network)
	address := b.PlaylistURL(b.cdns[0].URL, b.cdnCheck.Broadcast)
	if ok, err := b.playStream(t.Context(), address); ok != 3 || err != nil {
		t.Fatalf("%d requests, %v", ok, err)
	}
	const folder = "https://one.example/TOKEN/check.hang/"
	want := folder + "index.m3u8 " + folder + "360p/video.m3u8 " + folder + "360p/part5.mp4"
	if got := strings.Join(network.requests, " "); got != want {
		t.Errorf("asked for %s, want %s", got, want)
	}
	for _, reference := range []string{"", "http://127.0.0.1/", "//10.0.0.1/a", "http://one.example/a", "https://one.example:8443/a"} {
		if next, err := follow(address, reference); err == nil {
			t.Errorf("%q led to %s", reference, next)
		}
	}
	// Neither the address nor its token gets into the log.
	network.set("refuses", "one")
	if _, err := b.playStream(t.Context(), address); err == nil || strings.Contains(err.Error(), "TOKEN") {
		t.Errorf("error %v", err)
	}
}

// How soon a CDN that fails some requests is out is a matter of chance. The seed
// is fixed, so this gives the same answer each time.
func TestPartialFailureOdds(t *testing.T) {
	defer log.SetOutput(log.Writer())
	log.SetOutput(io.Discard)
	random := rand.New(rand.NewPCG(1, 2))
	check := func(c *cdn, at time.Time, rate float64, limit int) {
		for good := range 3 {
			if random.Float64() < rate {
				c.observe(at, good, errors.New("status 503"), limit)
				return
			}
		}
		c.observe(at, 3, nil, limit)
	}
	for _, limit := range []int{10, 25} {
		const runs = 2000
		out := 0
		for range runs {
			c, at := newCDN(CDN{ID: "x"}), time.Unix(0, 0)
			for range cdnWindow / cdnCheckEvery {
				check(c, at, 0, limit)
				at = at.Add(cdnCheckEvery)
			}
			for range time.Minute / cdnCheckEvery {
				check(c, at, 2*float64(limit)/100, limit)
				at = at.Add(cdnCheckEvery)
			}
			if !c.healthy.Load() {
				out++
			}
		}
		if out < runs*995/1000 {
			t.Errorf("at twice a threshold of %d%%, %d of %d were out after a minute", limit, out, runs)
		}
	}
	// A day of 1% errors at the lowest threshold costs little time.
	c, at, out := newCDN(CDN{ID: "x"}), time.Unix(0, 0), 0
	const day = int(24 * time.Hour / cdnCheckEvery)
	for range day {
		check(c, at, 0.01, minMaxErrorPercent)
		at = at.Add(cdnCheckEvery)
		if !c.healthy.Load() {
			out++
		}
	}
	if out > day/100 {
		t.Errorf("1%% errors kept a CDN out for %d of %d checks", out, day)
	}
}
