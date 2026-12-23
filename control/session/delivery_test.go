package session

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"github.com/subculture-collective/zaal/control/delivery"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func get(t *testing.T, h http.Handler, query, country string) (Reply, string) {
	t.Helper()
	r := httptest.NewRequest(http.MethodGet, "/api/session?broadcast=alice.hang"+query, nil)
	if country != "" {
		r.Header.Set("CF-IPCountry", country)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, r)
	var reply Reply
	if err := json.Unmarshal(rec.Body.Bytes(), &reply); err != nil || rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	return reply, rec.Body.String()
}

// The endpoint with two regions, while the relay in one stops answering its
// health checks and comes back. The bubble's clock drives the checks.
func TestUnhealthyRelay(t *testing.T) {
	path, _ := testKey(t)
	synctest.Test(t, func(t *testing.T) {
		signer, err := LoadSigner(path)
		if err != nil {
			t.Fatal(err)
		}
		broker, err := delivery.New(delivery.Config{
			Relays: []delivery.Relay{
				{ID: "eu", Region: "eu", Vendor: delivery.Own, URL: "https://eu.example", HealthURL: "https://eu.example/health"},
				{ID: "us", Region: "us", Vendor: delivery.Own, URL: "https://us.example", HealthURL: "https://us.example/health"},
				{ID: "other", Region: "eu", Vendor: "other", URL: "https://other.example", HealthURL: "https://other.example/health"},
			},
			Regions:       []delivery.Region{{ID: "eu", Countries: []string{"DE"}}},
			DefaultRegion: "us",
		})
		if err != nil {
			t.Fatal(err)
		}
		var down atomic.Value
		down.Store("")
		broker.Client = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
			res := &http.Response{StatusCode: 200, Body: http.NoBody, Request: r}
			if strings.Contains(down.Load().(string), r.URL.Host) {
				res.StatusCode = 502
			}
			return res, nil
		})}
		ctx, stop := context.WithCancel(t.Context())
		defer stop()
		go broker.Run(ctx)
		h := &Handler{Signer: signer, Config: Config{RelayURL: "https://relay.example", TTL: time.Minute}, Broker: broker, TrustProxy: true}
		expect := func(when, query, country, want string) {
			t.Helper()
			reply, _ := get(t, h, query, country)
			if reply.Relay != want || reply.RelayURL != "https://"+want+".example" || reply.Token == "" {
				t.Errorf("%s: relay %q at %s, want %s", when, reply.Relay, reply.RelayURL, want)
			}
		}

		synctest.Wait()
		expect("healthy", "", "DE", "eu")
		expect("no country", "", "", "us")
		expect("just lost", "&failed=eu", "DE", "us")
		expect("both lost", "&failed=eu&failed=us", "DE", "other")
		expect("renewal", "&relay=us", "DE", "us")

		down.Store("eu.example")
		time.Sleep(30 * time.Second)
		expect("one down", "", "DE", "us")
		expect("renewal on the one down", "&relay=eu", "DE", "us")

		down.Store("eu.example us.example")
		time.Sleep(30 * time.Second)
		expect("our relays down", "", "DE", "other")
		broker.Privacy = func(context.Context, string) (bool, error) { return true, nil }
		expect("our relays down, private stream", "", "DE", "eu")
		broker.Privacy = nil

		down.Store("")
		time.Sleep(30 * time.Second)
		expect("back", "", "DE", "eu")
		expect("renewal after it is back", "&relay=us", "DE", "us")

		h.TrustProxy = false
		expect("a header from nobody we trust", "", "DE", "us")
	})
}

// Without a broker the reply is what it was before there were several relays.
func TestReplyWithoutBroker(t *testing.T) {
	path, _ := testKey(t)
	signer, err := LoadSigner(path)
	if err != nil {
		t.Fatal(err)
	}
	signer.Now = func() time.Time { return time.Unix(1_800_000_000, 0) }
	h := &Handler{Signer: signer, TrustProxy: true, Config: Config{
		RelayURL: "https://relay.example", TTL: 5 * time.Minute, HLS: HLSLinks{Template: "/hls/{broadcast}/index.m3u8"},
	}}
	for _, query := range []string{"", "&relay=eu&failed=us"} {
		reply, body := get(t, h, query, "DE")
		want := fmt.Sprintf(`{"broadcast":"alice.hang","relay_url":"https://relay.example","token":%q,"expires_at":"2027-01-15T08:05:00Z","expires_in":300,"hls_url":"/hls/alice.hang/index.m3u8"}`+"\n", reply.Token)
		if body != want {
			t.Errorf("reply %s, want %s", body, want)
		}
	}
}
