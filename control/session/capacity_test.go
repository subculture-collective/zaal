package session

import (
	"context"
	"crypto/ed25519"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/subculture-collective/zaal/control/delivery"
)

// Two relays with room for two and three sessions fill up, and viewers go to
// LL-HLS until some leave. The fake relays report the sessions they really have,
// as moq-relay does, and the bubble's clock drives the readings.
func TestOverflowToHLS(t *testing.T) {
	path, _ := testKey(t)
	synctest.Test(t, func(t *testing.T) {
		signer, err := LoadSigner(path)
		if err != nil {
			t.Fatal(err)
		}
		relay := func(id string, sessions int) delivery.Relay {
			return delivery.Relay{ID: id, Region: "eu", Vendor: delivery.Own, URL: "https://" + id + ".example", HealthURL: "https://" + id + ".example/health",
				Capacity: &delivery.Capacity{Sessions: sessions}, UsageURL: "https://" + id + ".example/usage"}
		}
		broker, err := delivery.New(delivery.Config{Relays: []delivery.Relay{relay("one", 2), relay("two", 3)}, DefaultRegion: "eu"})
		if err != nil {
			t.Fatal(err)
		}
		broker.UsageToken = signer.UsageToken
		connected := map[string]*atomic.Int64{"one": {}, "two": {}}
		broker.Client = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			return &http.Response{StatusCode: 200, Body: http.NoBody, Request: r}, nil
		})}
		broker.UsageClient = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			id, _, _ := strings.Cut(r.URL.Host, ".")
			token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
			if err := VerifyUsage(signer.key.Public().(ed25519.PublicKey), token, r.URL.Host, time.Now()); err != nil {
				t.Errorf("relay %s: %v", id, err)
			}
			page := "# EOF\n" // no series before the first session
			if n := connected[id].Load(); n > 0 {
				page = fmt.Sprintf("moq_relay_sessions_connected{tier=\"\",state=\"active\"} %d\n# EOF\n", n)
			}
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(page)), Request: r}, nil
		})}
		ctx, stop := context.WithCancel(t.Context())
		defer stop()
		go broker.Run(ctx)
		h := &Handler{Signer: signer, Broker: broker, Config: Config{TTL: time.Minute, HLS: HLSLinks{Template: "/hls/{broadcast}/index.m3u8"}}}
		// join asks as a new player and connects where it is told to.
		join := func() (moq bool) {
			reply, body := get(t, h, "", "")
			// An older player connects whatever the reply says about LL-HLS.
			if reply.RelayURL == "" || reply.Token == "" || reply.HLSURL == "" {
				t.Errorf("not a usable reply: %s", body)
			}
			if reply.MoQRetryIn > 0 {
				if reply.MoQRetryIn < 120 || reply.MoQRetryIn >= 240 {
					t.Errorf("retry in %d s", reply.MoQRetryIn)
				}
				return false
			}
			connected[reply.Relay].Add(1)
			return true
		}
		readings := func() {
			time.Sleep(10 * time.Second)
			synctest.Wait()
		}

		synctest.Wait()
		moq := 0
		for range 20 {
			if join() {
				moq++
			}
		}
		if moq != 5 || connected["one"].Load() != 2 {
			t.Errorf("of 20 viewers at once %d got MoQ, %d on relay one", moq, connected["one"].Load())
		}
		readings()
		if join() {
			t.Error("a viewer got MoQ on a full relay")
		}
		if reply, _ := get(t, h, "&relay=one", ""); reply.Relay != "one" || reply.MoQRetryIn != 0 {
			t.Errorf("a viewer already on it was sent away: %+v", reply)
		}

		connected["two"].Add(-1)
		readings()
		if !join() || connected["two"].Load() != 3 {
			t.Error("the place that came free was not given out")
		}
		if join() {
			t.Error("and it was given out twice")
		}

		// Without LL-HLS there is nowhere else to go.
		h.Config.HLS.Template = ""
		if reply, body := get(t, h, "", ""); reply.RelayURL == "" || strings.Contains(body, "moq_retry_in") {
			t.Errorf("without LL-HLS: %s", body)
		}
	})
}

func TestUsageTokenIsForOneRelayAndAMinute(t *testing.T) {
	path, public := testKey(t)
	signer, err := LoadSigner(path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	signer.Now = func() time.Time { return now }
	token := signer.UsageToken("eu.example")
	viewer, _, err := signer.Sign(Claims{Subscribe: []string{"alice.hang"}, TTL: time.Minute})
	if err != nil {
		t.Fatal(err)
	}
	for name, tc := range map[string]struct {
		token, host string
		at          time.Time
		ok          bool
	}{
		"good":                       {token, "eu.example", now, true},
		"another relay":              {token, "us.example", now, false},
		"old":                        {token, "eu.example", now.Add(2 * time.Minute), false},
		"a viewer's token":           {viewer, "eu.example", now, false},
		"an LL-HLS token for a name": {SignHLS(signer.key, "eu.example", now.Add(time.Hour)), "eu.example", now, false},
		"none":                       {"", "eu.example", now, false},
	} {
		if err := VerifyUsage(public, tc.token, tc.host, tc.at); (err == nil) != tc.ok {
			t.Errorf("%s: %v", name, err)
		}
	}
}
