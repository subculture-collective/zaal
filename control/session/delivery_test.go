package session

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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
		// The vendor's viewer token, as a restart finds it. Nothing answers for a new one.
		state := filepath.Join(t.TempDir(), "state.json")
		text := fmt.Sprintf(`{"current":{"id":"1","secret":"shared","created":%q,"expires":%q}}`,
			time.Now().Format(time.RFC3339), time.Now().Add(time.Hour).Format(time.RFC3339))
		if err := os.WriteFile(state, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		broker, err := delivery.New(delivery.Config{
			Relays: []delivery.Relay{
				{ID: "eu", Region: "eu", Vendor: delivery.Own, URL: "https://eu.example", HealthURL: "https://eu.example/health"},
				{ID: "us", Region: "us", Vendor: delivery.Own, URL: "https://us.example", HealthURL: "https://us.example/health"},
				{ID: "other", Region: "eu", Vendor: "other", URL: "https://other.example/{token}", HealthURL: "https://other.example/health",
					PublishTokenFile: "/no/publish", ViewerTokens: &delivery.ViewerTokens{CloudflareAPI: "https://api.example/tokens", APITokenFile: "/no/api", StateFile: state}},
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
			// forwardd reports the stream at the vendor's relay all the time.
			report := httptest.NewRequest(http.MethodPost, "/internal/delivery", strings.NewReader(`{"published":{"other":["alice.hang"]}}`))
			broker.Sync(func(context.Context) ([]string, error) { return nil, nil })(httptest.NewRecorder(), report)
			reply, body := get(t, h, query, country)
			address := "https://" + want + ".example"
			if want == "other" {
				address += "/shared"
			}
			if reply.Relay != want || reply.RelayURL != address {
				t.Errorf("%s: relay %q at %s, want %s", when, reply.Relay, reply.RelayURL, want)
			}
			// Our token is for our relays, and the vendor's for the vendor's.
			if (reply.Token == "") != (want == "other") || strings.Contains(body, "shared") != (want == "other") {
				t.Errorf("%s: the wrong token for %s: %s", when, want, body)
			}
			if reply.ExpiresIn != 60 {
				t.Errorf("%s: renew in %d s", when, reply.ExpiresIn)
			}
		}

		synctest.Wait()
		expect("healthy", "", "DE", "eu")
		expect("no country", "", "", "us")
		expect("just lost", "&failed=eu", "DE", "us")
		expect("both lost", "&failed=eu&failed=us", "DE", "other")
		expect("renewal", "&relay=us", "DE", "us")
		expect("slow", "&relay=eu&slow=1", "DE", "us")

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

// A player must have come back for the next token before its vendor's is revoked.
func TestOverlapOutlastsASession(t *testing.T) {
	broker, err := delivery.New(delivery.Config{
		Relays:        []delivery.Relay{{ID: "eu", Region: "eu", Vendor: delivery.Own, URL: "https://eu.example", HealthURL: "https://eu.example"}},
		DefaultRegion: "eu",
	})
	if err != nil {
		t.Fatal(err)
	}
	if r := broker.Rotation; r.Overlap <= MaxTTL || r.Life <= r.Every+r.Overlap {
		t.Errorf("rotation %+v with sessions of up to %v", r, MaxTTL)
	}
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
	for _, query := range []string{"", "&relay=eu&failed=us&cdn=one&failed_cdn=two"} {
		reply, body := get(t, h, query, "DE")
		want := fmt.Sprintf(`{"broadcast":"alice.hang","relay_url":"https://relay.example","token":%q,"expires_at":"2027-01-15T08:05:00Z","expires_in":300,"hls_url":"/hls/alice.hang/index.m3u8"}`+"\n", reply.Token)
		if body != want {
			t.Errorf("reply %s, want %s", body, want)
		}
	}
}

// A delivery file without CDNs changes nothing about LL-HLS, and one without
// relays nothing about the relay.
func TestReplyWithCDNs(t *testing.T) {
	path, _ := testKey(t)
	signer, err := LoadSigner(path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1_800_000_000, 0)
	signer.Now = func() time.Time { return now }
	pub, key, _ := ed25519.GenerateKey(nil)
	h := &Handler{Signer: signer, Config: Config{
		RelayURL: "https://relay.example", TTL: 5 * time.Minute,
		HLS: HLSLinks{Template: "/hls/{token}/{broadcast}/index.m3u8", Key: key, TTL: time.Hour},
	}}
	token := SignHLS(key, "alice.hang", now.Add(time.Hour))
	for _, tc := range []struct {
		config                    delivery.Config
		query, relay, hls, choice string
	}{
		{
			config: delivery.Config{DefaultRegion: "eu", Relays: []delivery.Relay{
				{ID: "eu", Region: "eu", Vendor: delivery.Own, URL: "https://eu.example", HealthURL: "https://eu.example/health"},
			}},
			query: "&cdn=one&failed_cdn=two", relay: "https://eu.example", hls: "/hls/", choice: `,"relay":"eu"`,
		},
		{
			config: delivery.Config{CDNs: []delivery.CDN{
				{ID: "one", Vendor: "one", URL: "https://one.example/{token}/{broadcast}/index.m3u8", Weight: new(1000)},
				{ID: "two", Vendor: delivery.Own, URL: "https://two.example/{token}/{broadcast}/index.m3u8", Weight: new(0)},
			}},
			query: "", relay: "https://relay.example", hls: "https://one.example/", choice: `,"cdn":"one"`,
		},
		{
			config: delivery.Config{CDNs: []delivery.CDN{
				{ID: "one", Vendor: "one", URL: "https://one.example/{token}/{broadcast}/index.m3u8"},
				{ID: "two", Vendor: delivery.Own, URL: "https://two.example/{token}/{broadcast}/index.m3u8"},
			}},
			query: "&cdn=one&failed_cdn=one", relay: "https://relay.example", hls: "https://two.example/", choice: `,"cdn":"two"`,
		},
	} {
		if h.Broker, err = delivery.New(tc.config); err != nil {
			t.Fatal(err)
		}
		reply, body := get(t, h, tc.query, "")
		want := fmt.Sprintf(`{"broadcast":"alice.hang","relay_url":%q,"token":%q,"expires_at":"2027-01-15T08:05:00Z","expires_in":300,"hls_url":"%s%s/alice.hang/index.m3u8","hls_expires_in":3600%s}`+"\n",
			tc.relay, reply.Token, tc.hls, token, tc.choice)
		if body != want {
			t.Errorf("reply %s, want %s", body, want)
		}
	}
	if _, err := VerifyHLS([]ed25519.PublicKey{pub}, token, "alice.hang", now); err != nil {
		t.Error(err)
	}
}
