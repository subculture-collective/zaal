package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/subculture-collective/zaal/control/internal/vendortest"
)

// fakeAPI is a vendor's token API without a network.
type fakeAPI struct {
	made  int
	live  map[string]time.Time // when it was made, by ID
	down  bool
	stuck bool // cannot revoke
}

func (f *fakeAPI) Create(context.Context, string, time.Time) (string, string, error) {
	if f.down {
		return "", "", errors.New("down")
	}
	if f.live == nil {
		f.live = map[string]time.Time{}
	}
	f.made++
	id := fmt.Sprint(f.made)
	f.live[id] = time.Now()
	return id, "secret " + id, nil
}

func (f *fakeAPI) List(context.Context, string) ([]string, error) {
	if f.down {
		return nil, errors.New("down")
	}
	var ids []string
	for id := range f.live {
		ids = append(ids, id)
	}
	return ids, nil
}

func (f *fakeAPI) Revoke(_ context.Context, id string) error {
	if f.down || f.stuck {
		return errors.New("down")
	}
	delete(f.live, id)
	return nil
}

// A vendor's relay is no choice until forwardd says the broadcast is there, nor
// without a token for its viewers.
func TestVendorNeedsThePublisher(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		b := newBroker(t)
		vendor := b.relays[3]
		vendor.published = lease{}
		lost := Viewer{Broadcast: "alice.hang", Failed: []string{"eu-1", "eu-2", "us-1"}}
		expect := func(when string, v Viewer, want string) {
			t.Helper()
			got := b.Choose(t.Context(), v)
			if (got.ID == "other-eu") != (want == "other-eu") {
				t.Errorf("%s: sent to %s, want %s", when, got.ID, want)
			}
			if got.ID == "other-eu" && got.URL != "https://other.example/shared" {
				t.Errorf("%s: the address is %s", when, got.URL)
			}
		}
		live := []string{"alice.hang", "bob.hang"}
		var liveErr error
		sync := b.Sync(func(context.Context) ([]string, error) { return live, liveErr })
		report := func(body string) (int, []string) {
			t.Helper()
			rec := httptest.NewRecorder()
			sync(rec, httptest.NewRequest(http.MethodPost, "/internal/delivery", strings.NewReader(body)))
			var reply SyncReply
			_ = json.Unmarshal(rec.Body.Bytes(), &reply)
			return rec.Code, reply.Broadcasts
		}

		expect("nothing published", lost, "own")
		if code, got := report(`{"published":{}}`); code != 200 || !slices.Equal(got, live) {
			t.Errorf("may publish %v (status %d), want both", got, code)
		}
		expect("not there yet", lost, "own")
		report(`{"published":{"other-eu":["bob.hang"],"eu-1":["alice.hang"]}}`)
		expect("another stream is there", lost, "own")
		report(`{"published":{"other-eu":["alice.hang"]}}`)
		expect("published", lost, "other-eu")
		expect("published, but ours are fine", Viewer{Broadcast: "alice.hang"}, "own")
		expect("a renewal", Viewer{Broadcast: "alice.hang", Relay: "other-eu"}, "other-eu")
		report(`{"published":{}}`)
		expect("a renewal after it ended there", Viewer{Broadcast: "alice.hang", Relay: "other-eu"}, "own")

		report(`{"published":{"other-eu":["alice.hang"]}}`)
		time.Sleep(publishedFor)
		expect("forwardd went away", lost, "own")

		report(`{"published":{"other-eu":["alice.hang"]}}`)
		vendor.tokens.state.Current.Expires = time.Now().Add(b.Rotation.Overlap)
		expect("the token is about to run out", lost, "own")
		vendor.tokens.state.Current = nil
		expect("no token", lost, "own")

		b.Privacy = func(_ context.Context, broadcast string) (bool, error) {
			if broadcast == "alice.hang" {
				return true, nil
			}
			return false, nil
		}
		if _, got := report(`{"published":{}}`); !slices.Equal(got, []string{"bob.hang"}) {
			t.Errorf("may publish %v, want bob's stream only", got)
		}
		b.Privacy = func(context.Context, string) (bool, error) { return false, errors.New("no database") }
		if code, got := report(`{"published":{}}`); code != 200 || got == nil || len(got) != 0 {
			t.Errorf("may publish %v (status %d) with privacy unknown, want none", got, code)
		}
		liveErr = errors.New("no relay")
		if code, got := report(`{"published":{}}`); code != http.StatusBadGateway || got != nil {
			t.Errorf("status %d and %v without a list", code, got)
		}
		if code, _ := report(`{`); code != http.StatusBadRequest {
			t.Errorf("status %d for half a request", code)
		}
	})
}

func TestRotation(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		r := rotation
		api := &fakeAPI{}
		path := filepath.Join(t.TempDir(), "state.json")
		start := func() (*viewerTokens, context.CancelFunc) {
			tokens := newViewerTokens(Relay{ID: "other", ViewerTokens: &ViewerTokens{StateFile: path}})
			tokens.api = api
			ctx, stop := context.WithCancel(t.Context())
			done := make(chan struct{})
			go func() { defer close(done); tokens.run(ctx, r) }()
			synctest.Wait()
			return tokens, func() { stop(); <-done }
		}
		tokens, stop := start()
		if got := tokens.current(r); got != "secret 1" {
			t.Fatalf("hands out %q at first", got)
		}
		if info, err := os.Stat(path); err != nil || info.Mode().Perm() != 0o600 {
			t.Errorf("state file: %v, %v", info, err)
		}

		// Three days: a new token each day, and each old one works for the overlap.
		retired := map[string]time.Time{}
		last := "1"
		most := 0
		for range 3 * 24 * 60 {
			time.Sleep(time.Minute)
			synctest.Wait()
			now := strings.TrimPrefix(tokens.current(r), "secret ")
			if now != last {
				retired[last], last = time.Now(), now
			}
			if _, ok := api.live[now]; !ok {
				t.Fatalf("hands out %q, which is revoked", now)
			}
			for id, since := range retired {
				if _, ok := api.live[id]; ok {
					if time.Since(since) > r.Overlap+2*time.Minute {
						t.Fatalf("token %s still works %v after the next one", id, time.Since(since))
					}
				} else if time.Since(since) < r.Overlap-2*time.Minute {
					t.Fatalf("token %s was revoked %v after the next one", id, time.Since(since))
				}
			}
			most = max(most, len(api.live))
		}
		if api.made != 4 && api.made != 3 || most != 2 {
			t.Errorf("made %d tokens in three days, up to %d at once", api.made, most)
		}

		// A restart keeps the token, and clears up what a crash left at the vendor.
		stop()
		made := api.made
		api.live["orphan"] = time.Now()
		tokens, stop = start()
		if got := tokens.current(r); got != "secret "+last || api.made != made {
			t.Errorf("after a restart it hands out %q, and has made %d", got, api.made-made)
		}
		if _, ok := api.live["orphan"]; ok {
			t.Error("the orphan still works")
		}

		// A token that cannot be revoked does not hold up the next one.
		api.stuck = true
		time.Sleep(r.Every + r.Overlap + time.Minute)
		if got := tokens.current(r); got == "secret "+last || len(api.live) < 2 {
			t.Errorf("hands out %q with %d live", got, len(api.live))
		}
		api.stuck = false
		time.Sleep(time.Minute)
		if len(api.live) != 1 {
			t.Errorf("%d tokens work, want one", len(api.live))
		}

		// The API goes away: the token is handed out until it is about to run out.
		api.down = true
		var lasted time.Duration
		for tokens.current(r) != "" {
			time.Sleep(time.Minute)
			lasted += time.Minute
		}
		if lasted < r.Life-r.Every-r.Overlap || lasted > r.Life {
			t.Errorf("without the API the token was handed out for %v", lasted)
		}
		api.down = false
		time.Sleep(r.Check)
		synctest.Wait()
		if tokens.current(r) == "" {
			t.Error("no token once the API is back")
		}
		stop()

		// A lost state file means a new token, and the old one goes at once.
		if err := os.WriteFile(path, []byte("{"), 0o600); err != nil {
			t.Fatal(err)
		}
		_, stop = start()
		if len(api.live) != 1 {
			t.Errorf("%d tokens work after the state was lost, want one", len(api.live))
		}
		stop()
	})
}

func TestCloudflareAPI(t *testing.T) {
	vendor, _ := vendortest.New("api-token")
	server := httptest.NewServer(vendor)
	defer server.Close()
	file := filepath.Join(t.TempDir(), "api-token")
	if err := os.WriteFile(file, []byte("api-token\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	api := &cloudflareTokens{url: server.URL + vendortest.TokensPath, tokenFile: file}
	ctx := t.Context()
	expires := time.Now().Add(time.Hour)
	id, secret, err := api.Create(ctx, "mine", expires)
	if err != nil {
		t.Fatal(err)
	}
	made := vendor.Tokens()[2]
	if made.ID != id || made.Secret != secret || !slices.Equal(made.Operations, []string{"subscribe"}) || made.Expires.Unix() != expires.Unix() {
		t.Errorf("made %+v", made)
	}
	if ids, err := api.List(ctx, "mine"); err != nil || !slices.Equal(ids, []string{id}) {
		t.Errorf("lists %v, %v", ids, err)
	}
	for range 2 { // the second time it is gone already
		if err := api.Revoke(ctx, id); err != nil {
			t.Error(err)
		}
	}
	if n := len(vendor.Tokens()); n != 2 {
		t.Errorf("%d tokens left, want the relay's own two", n)
	}

	// One that could publish must not reach viewers.
	vendor.Operations = []string{"publish", "subscribe"}
	if _, _, err := api.Create(ctx, "mine", expires); err == nil || len(vendor.Tokens()) != 2 {
		t.Errorf("took a token that can publish: %v", err)
	}
	vendor.Operations = nil

	fails := func(name, want string) {
		t.Helper()
		_, _, err := api.Create(ctx, "mine", expires)
		if err == nil || !strings.Contains(err.Error(), want) || strings.Contains(err.Error(), "api-token") || strings.Contains(err.Error(), server.URL) {
			t.Errorf("%s: %v, want an error about %q", name, err, want)
		}
	}
	for range 8 {
		if _, _, err := api.Create(ctx, "mine", expires); err != nil {
			t.Fatal(err)
		}
	}
	fails("the eleventh token", "21009")
	vendor.APIToken = "another"
	fails("a refused API token", "403")
	vendor.SetDown(true)
	fails("a proxy's error page", "502")
	server.Close()
	fails("no server", "refused")
}
