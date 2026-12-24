package golive

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/session"
)

// site is a handler with one user signed in and a relay that carries live.
type site struct {
	*Handler
	mux     *http.ServeMux
	key     ed25519.PublicKey
	user    *auth.User
	userErr error
	live    []string
	liveErr error
}

func newSite(t *testing.T) *site {
	t.Helper()
	public, private, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	b64 := base64.RawURLEncoding.EncodeToString
	jwk, _ := json.Marshal(map[string]string{"kty": "OKP", "crv": "Ed25519", "x": b64(public), "d": b64(private.Seed()), "kid": "test"})
	path := filepath.Join(t.TempDir(), "signing.jwk")
	if err := os.WriteFile(path, jwk, 0o600); err != nil {
		t.Fatal(err)
	}
	signer, err := session.LoadSigner(path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1_800_000_000, 0)
	signer.Now = func() time.Time { return now }
	s := &site{key: public, user: &auth.User{ID: "1", Name: "Alice", Role: auth.Streamer}, mux: http.NewServeMux()}
	s.restart(Config{
		User:      func(*http.Request) (*auth.User, error) { return s.user, s.userErr },
		Slotted:   func(broadcast string) bool { return broadcast == "alice.hang" || broadcast == "admin.hang" },
		Announced: func(context.Context) ([]string, error) { return s.live, s.liveErr },
		Signer:    signer,
		RelayURL:  "https://relay.example",
		TTL:       5 * time.Minute,
	})
	return s
}

// restart replaces the handler, as a restart of controld does.
func (s *site) restart(cfg Config) {
	s.Handler, s.mux = New(cfg), http.NewServeMux()
	s.Routes(s.mux)
}

func (s *site) do(method, body string, header ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, "/api/channel/publish", strings.NewReader(body))
	for i := 0; i < len(header); i += 2 {
		req.Header.Set(header[i], header[i+1])
	}
	w := httptest.NewRecorder()
	s.mux.ServeHTTP(w, req)
	return w
}

// start goes live and returns the reply.
func (s *site) start(t *testing.T, body string) Reply {
	t.Helper()
	w := s.do("POST", body)
	if w.Code != 200 {
		t.Fatalf("POST %s: %d %s", body, w.Code, w.Body)
	}
	var reply Reply
	if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
		t.Fatal(err)
	}
	return reply
}

func (s *site) want(t *testing.T, w *httptest.ResponseRecorder, status int) {
	t.Helper()
	if w.Code != status {
		t.Fatalf("status %d %s, want %d", w.Code, w.Body, status)
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control %q", got)
	}
	if status != 200 && strings.Contains(w.Body.String(), "token") {
		t.Fatalf("a refusal mentions a token: %s", w.Body)
	}
}

func claims(t *testing.T, token string, key ed25519.PublicKey) map[string]any {
	t.Helper()
	part := strings.Split(token, ".")
	if len(part) != 3 {
		t.Fatal("not a JWT")
	}
	signature, _ := base64.RawURLEncoding.DecodeString(part[2])
	if !ed25519.Verify(key, []byte(part[0]+"."+part[1]), signature) {
		t.Fatal("the signature does not verify")
	}
	raw, _ := base64.RawURLEncoding.DecodeString(part[1])
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// The token lets a streamer publish their own broadcast, and do nothing else.
func TestTokenAllowsOwnBroadcastOnly(t *testing.T) {
	s := newSite(t)
	w := s.do("POST", "")
	s.want(t, w, 200)
	reply := s.start(t, `{"take_over":true}`)
	if reply.Broadcast != "alice.hang" || reply.RelayURL != "https://relay.example" || reply.ExpiresIn != 300 || reply.Session == "" ||
		!reply.ServerTime.Equal(time.Unix(1_800_000_000, 0)) {
		t.Fatalf("reply %+v", reply)
	}
	got := claims(t, reply.Token, s.key)
	if !reflect.DeepEqual(got["publish"], []any{"alice.hang/**"}) {
		t.Fatalf("publish %v", got["publish"])
	}
	if _, ok := got["subscribe"]; ok {
		t.Fatalf("subscribe %v", got["subscribe"])
	}
	if got["exp"] != float64(1_800_000_300) {
		t.Fatalf("exp %v", got["exp"])
	}
	s.user = &auth.User{ID: "2", Name: "Admin", Role: auth.Admin}
	if reply := s.start(t, "{}"); reply.Broadcast != "admin.hang" {
		t.Fatalf("an administrator with a slot got %+v", reply)
	}
}

func TestWhoGetsNoToken(t *testing.T) {
	for name, tc := range map[string]struct {
		change func(*site)
		body   string
		status int
	}{
		"signed out":      {func(s *site) { s.user = nil }, "{}", 401},
		"viewer":          {func(s *site) { s.user.Role = auth.Viewer }, "{}", 403},
		"moderator":       {func(s *site) { s.user.Role = auth.Moderator }, "{}", 403},
		"no ingest slot":  {func(s *site) { s.user.Name = "bob" }, "{}", 403},
		"database down":   {func(s *site) { s.userErr = errors.New("down") }, "{}", 500},
		"no signing key":  {func(s *site) { s.Signer = nil }, "{}", 503},
		"relay down":      {func(s *site) { s.liveErr = errors.New("down") }, "{}", 503},
		"not JSON":        {func(*site) {}, "{", 400},
		"other broadcast": {func(*site) {}, `{"broadcast":"bob.hang"}`, 400},
		"made-up session": {func(*site) {}, `{"session":"x"}`, 400},
		"live elsewhere":  {func(s *site) { s.live = []string{"bob.hang", "alice.hang"} }, "{}", 409},
	} {
		t.Run(name, func(t *testing.T) {
			s := newSite(t)
			tc.change(s)
			s.want(t, s.do("POST", tc.body), tc.status)
		})
	}
	t.Run("another site's page", func(t *testing.T) {
		s := newSite(t)
		for _, method := range []string{"POST", "DELETE"} {
			if w := s.do(method, "{}", "Sec-Fetch-Site", "cross-site"); w.Code != 403 {
				t.Fatalf("%s: %d", method, w.Code)
			}
		}
	})
	t.Run("too often", func(t *testing.T) {
		s := newSite(t)
		for range 15 {
			s.want(t, s.do("POST", "{}"), 200)
		}
		w := s.do("POST", "{}")
		s.want(t, w, 429)
		if w.Header().Get("Retry-After") == "" {
			t.Fatal("no Retry-After")
		}
	})
}

// Someone live from streaming software goes on until the streamer says otherwise.
func TestTakingOverIsAChoice(t *testing.T) {
	s := newSite(t)
	// A rendition or a longer name is not the channel itself.
	s.live = []string{"alice.hang/transcode.hang", "alice.hang2"}
	first := s.start(t, "{}")
	s.live = []string{"alice.hang"}
	w := s.do("POST", "{}")
	s.want(t, w, 409)
	if !strings.Contains(w.Body.String(), `"live":true`) {
		t.Fatalf("body %s", w.Body)
	}
	// A refused start leaves the stream that is on alone.
	s.start(t, `{"session":"`+first.Session+`"}`)
	second := s.start(t, `{"take_over":true}`)
	s.want(t, s.do("POST", `{"session":"`+first.Session+`"}`), 410)
	s.start(t, `{"session":"`+second.Session+`"}`)
}

// A page that asked to replace a stream and never got on air leaves it alone.
func TestFailedTakeOverEndsNothing(t *testing.T) {
	s := newSite(t)
	first := s.start(t, "{}")
	failed := s.start(t, `{"take_over":true}`)
	s.want(t, s.do("DELETE", `{"session":"`+failed.Session+`"}`), 204)
	s.want(t, s.do("POST", `{"session":"`+failed.Session+`"}`), 410)
	s.start(t, `{"session":"`+first.Session+`"}`)

	// One that renewed was live, and nothing comes back after it.
	second := s.start(t, `{"take_over":true}`)
	s.start(t, `{"session":"`+second.Session+`"}`)
	s.want(t, s.do("DELETE", `{"session":"`+second.Session+`"}`), 204)
	s.want(t, s.do("POST", `{"session":"`+first.Session+`"}`), 410)
}

func TestRenewal(t *testing.T) {
	s := newSite(t)
	first := s.start(t, "{}")
	renew := `{"session":"` + first.Session + `"}`
	// The stream itself is what the relay carries now.
	s.live = []string{"alice.hang"}
	next := s.start(t, renew)
	if next.Session != first.Session || next.Token == first.Token || next.Broadcast != first.Broadcast {
		t.Fatalf("renewed %+v from %+v", next, first)
	}

	// A restart of controld ends no stream.
	s.restart(s.Config)
	s.start(t, renew)

	// Signing out, or losing the role or the slot, does.
	user := *s.user
	s.user = nil
	s.want(t, s.do("POST", renew), 401)
	s.user = &auth.User{ID: user.ID, Name: user.Name, Role: auth.Viewer}
	s.want(t, s.do("POST", renew), 403)
	s.user = &user
	s.start(t, renew)
	s.Slotted = func(string) bool { return false }
	s.want(t, s.do("POST", renew), 403)
}

func TestEndedStreamStaysEnded(t *testing.T) {
	s := newSite(t)
	first := s.start(t, "{}")
	second := s.start(t, "{}")
	// An older page's goodbye does not end the stream that replaced it.
	s.want(t, s.do("DELETE", `{"session":"`+first.Session+`"}`), 204)
	s.start(t, `{"session":"`+second.Session+`"}`)
	s.want(t, s.do("DELETE", `{"session":"`+second.Session+`"}`), 204)
	s.want(t, s.do("POST", `{"session":"`+second.Session+`"}`), 410)
	// The streamer can go live again.
	s.start(t, "{}")

	s.user = nil
	s.want(t, s.do("DELETE", `{"session":"`+second.Session+`"}`), 401)
}
