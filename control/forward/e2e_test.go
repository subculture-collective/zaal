package forward

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/delivery"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/internal/vendortest"
	"github.com/subculture-collective/zaal/control/session"
)

const root = "../.."

// TestVendorRelay runs the real thing on this machine (`make e2e-forward`): our relay, a
// second one that stands in for another vendor's, the control plane's part and the
// supervisor. The second relay speaks moq-transport draft 18 only and takes the vendor's
// tokens in the URL's path. It needs ffmpeg and a few minutes.
func TestVendorRelay(t *testing.T) {
	if os.Getenv("FORWARD_E2E") == "" {
		t.Skip("set FORWARD_E2E=1; make e2e-forward does")
	}
	s := startStack(t)

	t.Run("a public stream appears, a private one never does", func(t *testing.T) {
		s.setPrivate("secret.hang", true)
		s.publish(t, "secret.hang")
		s.own.waitFor(t, "secret.hang", true, time.Now())
		var took []string
		var worst time.Duration
		for i := range 10 {
			name := fmt.Sprintf("run%d.hang", i)
			stop := s.publish(t, name)
			live := s.own.waitFor(t, name, true, time.Time{})
			there := s.vendor.waitFor(t, name, true, time.Time{})
			d := there.Sub(live)
			took, worst = append(took, fmt.Sprint(d.Milliseconds())), max(worst, d)
			stop()
			s.vendor.waitFor(t, name, false, there)
		}
		t.Logf("from live on our relay to on offer at the vendor's, ms: %s; load %s", strings.Join(took, " "), load())
		if worst > 2*time.Second {
			t.Errorf("the slowest took %v", worst)
		}
	})

	stop := s.publish(t, "alice.hang")
	defer stop()
	s.vendor.waitFor(t, "alice.hang", true, time.Time{})

	t.Run("every rendition arrives", func(t *testing.T) {
		transcode := s.start(t, "transcode", s.ownEnv(t, session.Claims{Publish: []string{"alice.hang"}, Subscribe: []string{"alice.hang"}}),
			s.moq, "--connect", s.ownURL, "--connect-websocket-enabled=false", "--broadcast", "alice.hang", "transcode")
		defer transcode.stop()
		s.vendor.waitFor(t, "alice.hang/transcode.hang", true, time.Time{})
		file := filepath.Join(s.dir, "ladder.ts")
		viewer := s.view(t, s.vendorURL+"/"+s.subscribeToken(), "alice.hang/transcode.hang", file)
		time.Sleep(10 * time.Second)
		viewer.stop()
		out, err := exec.Command("ffprobe", "-v", "error", "-count_frames", "-show_entries", "stream=codec_type,height,nb_read_frames",
			"-of", "compact=p=0", file).CombinedOutput()
		t.Logf("read back from the vendor's relay (%v):\n%s", err, out)
		for _, height := range []string{"720", "480", "360"} {
			if !strings.Contains(string(out), "height="+height) {
				t.Errorf("no %sp", height)
			}
		}
		if !strings.Contains(string(out), "codec_type=audio") {
			t.Error("no sound")
		}
	})

	t.Run("a stream made private is withdrawn", func(t *testing.T) {
		at := time.Now()
		s.setPrivate("alice.hang", true)
		gone := s.vendor.waitFor(t, "alice.hang", false, at)
		t.Logf("withdrawn %d ms after it was made private", gone.Sub(at).Milliseconds())
		if gone.Sub(at) > 2*time.Second {
			t.Error("that is too long")
		}
		if got := s.session(t, "alice.hang", "&failed=own-1&relay=vendor-1"); got.Relay != "own-1" || got.Token == "" {
			t.Errorf("a viewer of a private stream is sent to %s", got.Relay)
		}
		time.Sleep(3 * time.Second)
		if s.vendor.has("alice.hang") || !s.own.has("alice.hang") {
			t.Error("it is back at the vendor's, or gone from ours")
		}
		at = time.Now()
		s.setPrivate("alice.hang", false)
		s.vendor.waitFor(t, "alice.hang", true, at)
	})

	t.Run("the choice of relay", func(t *testing.T) {
		s.waitSession(t, "alice.hang", "&failed=own-1", "vendor-1")
		if got := s.session(t, "alice.hang", ""); got.Relay != "own-1" {
			t.Errorf("while ours is fine a viewer is sent to %s", got.Relay)
		}
		if got := s.session(t, "nobody.hang", "&failed=own-1"); got.Relay != "own-1" {
			t.Errorf("a stream that is not at the vendor's sends its viewer to %s", got.Relay)
		}
	})

	t.Run("the publisher comes back", func(t *testing.T) {
		watch := s.view(t, s.ownURL+"/?jwt="+s.sign(t, session.Claims{Subscribe: []string{"alice.hang"}}), "alice.hang", "")
		defer watch.stop()
		time.Sleep(3 * time.Second)
		watch.resetGap()

		at := time.Now()
		s.vendorRelay.kill()
		s.vendor.waitFor(t, "alice.hang", false, at)
		// Its viewers go elsewhere as soon as the publisher knows.
		s.waitSession(t, "alice.hang", "&failed=own-1", "own-1")
		t.Logf("no new viewers are sent there %d ms after the relay was killed", time.Since(at).Milliseconds())
		time.Sleep(5 * time.Second)
		up := time.Now()
		s.startVendorRelay(t)
		back := s.vendor.waitFor(t, "alice.hang", true, up)
		t.Logf("back %d ms after the relay was started again", back.Sub(up).Milliseconds())
		if back.Sub(up) > backoffMax+3*time.Second {
			t.Error("that is more than the longest wait")
		}

		// The vendor closes the sessions, and has withdrawn the old publish token.
		time.Sleep(backoffReset)
		s.renewPublishToken(t)
		s.fake.SetClosing(true)
		at = time.Now()
		res, err := http.Post("http://"+s.addr(portVendorInternal)+"/sessions/revalidate", "", nil)
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		gone := s.vendor.waitFor(t, "alice.hang", false, at)
		s.fake.SetClosing(false)
		back = s.vendor.waitFor(t, "alice.hang", true, gone)
		t.Logf("the vendor closed its sessions (%d %s); back %d ms later with the new publish token", res.StatusCode, bytes.TrimSpace(body), back.Sub(gone).Milliseconds())

		gap, ok := watch.gap()
		t.Logf("our relay's viewer: longest pause %d ms, one session throughout: %v; load %s", gap.Milliseconds(), ok, load())
		if gap > time.Second || !ok {
			t.Error("our relay's viewer noticed")
		}
	})

	t.Run("the viewers' token rotates", func(t *testing.T) {
		first := s.waitSession(t, "alice.hang", "&failed=own-1", "vendor-1")
		last := time.Now() // when the first token was last handed out
		if first.Token != "" || !strings.HasPrefix(first.RelayURL, s.vendorURL+"/secret-") {
			t.Fatalf("the reply for the vendor's relay has the token %q", first.Token)
		}
		early := s.view(t, first.RelayURL, "alice.hang", "")
		defer early.stop()
		early.waitBytes(t)
		// It cannot publish.
		intruder := s.start(t, "intruder", nil, "sh", "-c",
			fmt.Sprintf(`cat %s | %s --connect %s --connect-websocket-enabled=false --connect-version moq-transport-18 --broadcast intruder.hang import ts`,
				filepath.Join(s.dir, "ladder.ts"), s.moq, first.RelayURL))
		time.Sleep(2 * time.Second)
		intruder.stop()
		if s.vendor.has("intruder.hang") {
			t.Error("a viewer's token can publish")
		}

		// The old token may have been replaced already, so this is not always seen here.
		next := s.session(t, "alice.hang", "&failed=own-1")
		for next.RelayURL == first.RelayURL {
			last = time.Now()
			time.Sleep(20 * time.Millisecond)
			next = s.session(t, "alice.hang", "&failed=own-1")
		}
		if !s.canWatch(t, first.RelayURL) || !s.canWatch(t, next.RelayURL) {
			t.Error("one of the two tokens is refused in the overlap")
		}
		old := strings.TrimPrefix(first.RelayURL, s.vendorURL+"/")
		for slices.ContainsFunc(s.fake.Tokens(), func(token vendortest.Token) bool { return token.Secret == old }) {
			if time.Since(last) > 2*testRotation.Overlap {
				t.Fatal("the old token is never revoked")
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Logf("revoked %v after it was last handed out; sessions are renewed within %v", time.Since(last).Round(10*time.Millisecond), sessionTTL)
		if time.Since(last) < sessionTTL {
			t.Error("a player that had just got it could not have renewed yet")
		}
		if s.canWatch(t, first.RelayURL) {
			t.Error("the revoked token still opens sessions")
		}
		if now := s.session(t, "alice.hang", "&failed=own-1"); !s.canWatch(t, now.RelayURL) {
			t.Error("the current token does not work")
		}
		if n := len(s.fake.Tokens()); n > 10 {
			t.Errorf("%d tokens", n)
		}
		early.resetGap()
		time.Sleep(2 * time.Second)
		gap, ok := early.gap()
		t.Logf("the viewer who joined with the revoked token: still on: %v, longest pause %d ms", ok, gap.Milliseconds())
	})

	if s.vendor.everHad("secret.hang") {
		t.Error("the private stream was at the vendor's relay")
	}
	s.checkLogs(t)
}

var testRotation = delivery.Rotation{Every: 25 * time.Second, Overlap: 15 * time.Second, Life: 5 * time.Minute, Check: 200 * time.Millisecond}

// A third of the overlap, as in production: session.MaxTTL is 10 minutes of 30.
const sessionTTL = 5 * time.Second

const (
	portOwn = iota
	portOwnAuth
	portVendor
	portVendorAPI
	portVendorInternal
)

type stack struct {
	t                 *testing.T // its cleanup outlasts the subtests
	dir, moq, relay   string
	base              int
	ownURL, vendorURL string
	key, publishFile  string
	signer            *session.Signer
	fake              *vendortest.Vendor
	broker            *delivery.Broker
	sessions          *session.Handler
	vendorRelay       *command
	own, vendor       *listing

	mu      sync.Mutex
	private map[string]bool
	secrets []string
	log     lockedBuffer
}

func startStack(t *testing.T) *stack {
	abs := func(path string) string {
		path, err := filepath.Abs(filepath.Join(root, path))
		if err != nil {
			t.Fatal(err)
		}
		return path
	}
	base := 4640
	if port := os.Getenv("FORWARD_E2E_PORT"); port != "" {
		var err error
		if base, err = strconv.Atoi(port); err != nil {
			t.Fatal(err)
		}
	}
	s := &stack{t: t, dir: t.TempDir(), moq: abs(".tools/bin/moq"), relay: abs(".tools/bin/moq-relay"), base: base, private: map[string]bool{}}
	log.SetOutput(io.MultiWriter(os.Stderr, &s.log))
	t.Cleanup(func() { log.SetOutput(os.Stderr) })
	s.ownURL, s.vendorURL = "http://"+s.addr(portOwn), "http://"+s.addr(portVendor)

	// Our relay, which wants our tokens as in production.
	s.key = filepath.Join(s.dir, "signing.jwk")
	if out, err := exec.Command(s.moq, "auth", "generate", "--algorithm", "EdDSA", "--out", s.key).CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	var err error
	if s.signer, err = session.LoadSigner(s.key); err != nil {
		t.Fatal(err)
	}
	s.start(t, "auth", nil, s.moq, "auth", "serve", "--listen", s.addr(portOwnAuth), "--key", s.key)
	s.start(t, "own-relay", []string{"MOQ_LISTEN=" + s.addr(portOwn), "MOQ_WEB_HTTP_LISTEN=" + s.addr(portOwn), "MOQ_AUTH_URL=http://" + s.addr(portOwnAuth) + "/"},
		s.relay, abs("dev/relay-auth.toml"))
	waitHTTP(t, s.ownURL+"/certificate.sha256")

	// The vendor's.
	fake, publishToken := vendortest.New("api-token")
	s.fake = fake
	listener, err := net.Listen("tcp", s.addr(portVendorAPI))
	if err != nil {
		t.Fatal(err)
	}
	api := &http.Server{Handler: fake}
	go api.Serve(listener)
	t.Cleanup(func() { api.Close() })
	s.startVendorRelay(t)

	// The control plane's part.
	apiFile := filepath.Join(s.dir, "api-token")
	s.publishFile = filepath.Join(s.dir, "publish-token")
	for path, text := range map[string]string{apiFile: "api-token", s.publishFile: publishToken} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	s.secrets = append(s.secrets, publishToken)
	config := filepath.Join(s.dir, "delivery.json")
	text, _ := json.Marshal(map[string]any{
		"default_region": "home",
		"relays": []any{
			map[string]any{"id": "own-1", "region": "home", "vendor": "own", "url": s.ownURL, "health_url": s.ownURL + "/health"},
			map[string]any{
				"id": "vendor-1", "region": "home", "vendor": "a-vendor", "url": s.vendorURL + "/{token}", "publish_token_file": s.publishFile,
				"viewer_tokens": map[string]any{
					"cloudflare_api": "http://" + s.addr(portVendorAPI) + vendortest.TokensPath,
					"api_token_file": apiFile, "state_file": filepath.Join(s.dir, "state.json"),
				},
			},
		},
	})
	if err := os.WriteFile(config, text, 0o600); err != nil {
		t.Fatal(err)
	}
	cfg, err := delivery.Load(config)
	if err != nil {
		t.Fatal(err)
	}
	if s.broker, err = delivery.New(cfg); err != nil {
		t.Fatal(err)
	}
	s.broker.Rotation = testRotation
	s.broker.Privacy = func(_ context.Context, broadcast string) (bool, error) {
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.private[broadcast], nil
	}
	s.sessions = &session.Handler{Signer: s.signer, Broker: s.broker, Config: session.Config{TTL: sessionTTL}}
	announced, err := directory.NewRelay(s.ownURL + "?jwt=" + s.watchAll(t))
	if err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.Handle("POST /internal/delivery", s.broker.Sync(func(ctx context.Context) ([]string, error) {
		paths, err := announced.Announced(ctx)
		return slices.DeleteFunc(paths, func(path string) bool { return strings.Contains(path, "/") }), err
	}))
	internal, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: mux}
	go server.Serve(internal)
	t.Cleanup(func() { server.Close() })

	supervisor := &Supervisor{
		Relays: cfg.Relays[1:], Control: "http://" + internal.Addr().String(), From: s.ownURL,
		Bin: abs("services/forward/target/release/switch-tv-forward"),
		Token: func(broadcast string) (string, error) {
			token, _, err := s.signer.Sign(session.Claims{Subscribe: []string{broadcast}, TTL: time.Hour})
			return token, err
		},
	}
	ctx, stop := context.WithCancel(context.Background())
	var running sync.WaitGroup
	running.Go(func() { s.broker.Run(ctx) })
	running.Go(func() { supervisor.Run(ctx) })
	t.Cleanup(func() { stop(); running.Wait() })

	s.own = s.list(t, "own-list", s.ownURL+"/?jwt="+s.watchAll(t))
	s.vendor = s.list(t, "vendor-list", s.vendorURL+"/"+s.subscribeToken(), "--connect-version", "moq-transport-18")
	return s
}

func (s *stack) addr(port int) string { return fmt.Sprintf("127.0.0.1:%d", s.base+port) }

func (s *stack) startVendorRelay(t *testing.T) {
	s.vendorRelay = s.start(s.t, "vendor-relay", []string{
		"MOQ_LISTEN=" + s.addr(portVendor), "MOQ_WEB_HTTP_LISTEN=" + s.addr(portVendor), "MOQ_INTERNAL_LISTEN=" + s.addr(portVendorInternal),
		"MOQ_LISTEN_VERSION=moq-transport-18", "MOQ_AUTH_URL=http://" + s.addr(portVendorAPI) + vendortest.AuthPath,
	}, s.relay, filepath.Join(root, "dev/relay-auth.toml"))
	waitHTTP(t, s.vendorURL+"/certificate.sha256")
}

// subscribeToken is the vendor's own first viewer token, for the tests' eyes.
func (s *stack) subscribeToken() string {
	return s.fake.Tokens()[slices.IndexFunc(s.fake.Tokens(), func(t vendortest.Token) bool { return t.Label == "default subscribe" })].Secret
}

// renewPublishToken replaces the publish token as the owner would.
func (s *stack) renewPublishToken(t *testing.T) {
	t.Helper()
	do := func(method, path, body string) {
		req, _ := http.NewRequest(method, "http://"+s.addr(portVendorAPI)+vendortest.TokensPath+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer api-token")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode > 299 {
			t.Fatalf("%s: %s", method, res.Status)
		}
	}
	old, _ := os.ReadFile(s.publishFile)
	do(http.MethodPost, "", `{"operations":["publish"],"label":"publish 2","expires":"`+time.Now().Add(time.Hour).Format(time.RFC3339)+`"}`)
	for _, token := range s.fake.Tokens() {
		if token.Label == "publish 2" {
			s.secrets = append(s.secrets, token.Secret)
			if err := os.WriteFile(s.publishFile, []byte(token.Secret), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		if token.Secret == string(old) {
			do(http.MethodDelete, "/"+token.ID, "")
		}
	}
}

func (s *stack) setPrivate(broadcast string, private bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.private[broadcast] = private
}

func (s *stack) sign(t *testing.T, claims session.Claims) string {
	t.Helper()
	claims.TTL = time.Hour
	token, _, err := s.signer.Sign(claims)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// watchAll is a token for every broadcast, which Signer does not write.
func (s *stack) watchAll(t *testing.T) string {
	t.Helper()
	out, err := exec.Command(s.moq, "auth", "sign", "--key", s.key, "--subscribe", "", "--ttl", "1h").Output()
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(out))
}

func (s *stack) ownEnv(t *testing.T, claims session.Claims) []string {
	return []string{"MOQ_CONNECT_TOKEN=" + s.sign(t, claims)}
}

func (s *stack) publish(t *testing.T, broadcast string) (stop func()) {
	c := s.start(t, "publish-"+broadcast, append(s.ownEnv(t, session.Claims{Publish: []string{broadcast}}), "MOQ_BIN="+s.moq),
		filepath.Join(root, "scripts/publish-test-pattern.sh"), s.ownURL, broadcast)
	return c.stop
}

// session asks the control plane as a player does.
func (s *stack) session(t *testing.T, broadcast, query string) session.Reply {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, "/api/session?broadcast="+broadcast+query, nil)
	rec := &recorder{header: http.Header{}}
	s.sessions.ServeHTTP(rec, req)
	var reply session.Reply
	if err := json.Unmarshal(rec.body.Bytes(), &reply); err != nil {
		t.Fatalf("%v: %s", err, rec.body.String())
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, secret := range s.secrets {
		if strings.Contains(rec.body.String(), secret) {
			t.Error("the reply holds the publish token")
		}
	}
	return reply
}

type recorder struct {
	header http.Header
	body   bytes.Buffer
}

func (r *recorder) Header() http.Header         { return r.header }
func (r *recorder) Write(p []byte) (int, error) { return r.body.Write(p) }
func (r *recorder) WriteHeader(int)             {}

func (s *stack) waitSession(t *testing.T, broadcast, query, relay string) session.Reply {
	t.Helper()
	for deadline := time.Now().Add(35 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		reply := s.session(t, broadcast, query)
		if reply.Relay == relay {
			return reply
		}
		if time.Now().After(deadline) {
			t.Fatalf("still sent to %s, want %s", reply.Relay, relay)
		}
	}
}

// view watches a broadcast, over draft 18 if it is on the vendor's relay. It writes to file,
// or only counts if that is empty.
func (s *stack) view(t *testing.T, address, broadcast, file string) *command {
	args := []string{"--connect", address, "--connect-websocket-enabled=false", "--broadcast", broadcast, "export", "ts"}
	if strings.HasPrefix(address, s.vendorURL) {
		args = append([]string{"--connect-version", "moq-transport-18"}, args...)
	}
	c := s.prepare("view", nil, s.moq, args...)
	c.media = true
	if file != "" {
		out, err := os.Create(file)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { out.Close() })
		c.copyTo = out
	}
	s.run(t, c)
	return c
}

func (s *stack) canWatch(t *testing.T, address string) bool {
	c := s.view(t, address, "alice.hang", "")
	defer c.stop()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline) && !c.exited(); time.Sleep(20 * time.Millisecond) {
		if c.bytes() > 0 {
			return true
		}
	}
	return false
}

// checkLogs looks for tokens in what our own side logged.
func (s *stack) checkLogs(t *testing.T) {
	t.Helper()
	text := s.log.String()
	for _, token := range s.fake.Tokens() {
		s.secrets = append(s.secrets, token.Secret)
	}
	for _, secret := range append(s.secrets, "eyJ") {
		if strings.Contains(text, secret) {
			t.Error("a token is in the log")
		}
	}
	if !strings.Contains(text, "is published to vendor-1") {
		t.Error("the log was not read")
	}
}

// listing follows what a relay announces, over any number of sessions.
type listing struct {
	mu     sync.Mutex
	events []listed
}

type listed struct {
	path    string
	present bool
	at      time.Time
}

func (s *stack) list(t *testing.T, name, address string, args ...string) *listing {
	l := &listing{}
	ctx, stop := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		for ctx.Err() == nil {
			cmd := exec.CommandContext(ctx, s.moq, append(args, "--connect", address, "--connect-websocket-enabled=false", "announced", "--json")...)
			out, err := cmd.StdoutPipe()
			if err != nil || cmd.Start() != nil {
				return
			}
			for lines := bufio.NewScanner(out); lines.Scan(); {
				l.add(lines.Text())
			}
			_ = cmd.Wait()
			// The session ended, and with it everything it listed.
			l.clear()
			time.Sleep(50 * time.Millisecond)
		}
	}()
	t.Cleanup(func() { stop(); <-done })
	return l
}

func (l *listing) add(line string) {
	var event struct {
		Path   string `json:"path"`
		Active bool   `json:"active"`
	}
	if json.Unmarshal([]byte(line), &event) != nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.events = append(l.events, listed{event.Path, event.Active, time.Now()})
}

func (l *listing) clear() {
	l.mu.Lock()
	defer l.mu.Unlock()
	for path := range l.present() {
		l.events = append(l.events, listed{path, false, time.Now()})
	}
}

func (l *listing) present() map[string]bool {
	now := map[string]bool{}
	for _, e := range l.events {
		if e.present {
			now[e.path] = true
		} else {
			delete(now, e.path)
		}
	}
	return now
}

func (l *listing) has(path string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.present()[path]
}

func (l *listing) everHad(path string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.ContainsFunc(l.events, func(e listed) bool { return e.path == path || strings.HasPrefix(e.path, path+"/") })
}

// waitFor returns when path became present or absent, the first time after since. A state
// from before since counts as since.
func (l *listing) waitFor(t *testing.T, path string, present bool, since time.Time) time.Time {
	t.Helper()
	for deadline := time.Now().Add(40 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		l.mu.Lock()
		at, now := time.Time{}, false
		for _, e := range l.events {
			if e.path != path {
				continue
			}
			if now = e.present; now == present && !e.at.Before(since) {
				at = e.at
				break
			}
			at = e.at
		}
		known := !at.IsZero()
		l.mu.Unlock()
		if now == present && known {
			if at.Before(since) {
				return since
			}
			return at
		}
	}
	t.Fatalf("%s: not present=%v in time", path, present)
	return time.Time{}
}

// command is a process in a group of its own.
type command struct {
	name   string
	cmd    *exec.Cmd
	media  bool
	copyTo io.Writer
	log    lockedBuffer
	done   chan struct{}

	mu      sync.Mutex
	n       int
	last    time.Time
	longest time.Duration
}

func (s *stack) prepare(name string, env []string, bin string, args ...string) *command {
	c := &command{name: name, cmd: exec.Command(bin, args...), done: make(chan struct{})}
	c.cmd.Env = append(slices.DeleteFunc(os.Environ(), func(v string) bool { return strings.HasPrefix(v, "MOQ_") }), env...)
	c.cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return c
}

func (s *stack) start(t *testing.T, name string, env []string, bin string, args ...string) *command {
	t.Helper()
	c := s.prepare(name, env, bin, args...)
	s.run(t, c)
	return c
}

func (s *stack) run(t *testing.T, c *command) {
	t.Helper()
	c.cmd.Stderr = &c.log
	if c.media {
		c.cmd.Stdout = c
	} else {
		c.cmd.Stdout = &c.log
	}
	if err := c.cmd.Start(); err != nil {
		t.Fatalf("%s: %v", c.name, err)
	}
	go func() { _ = c.cmd.Wait(); close(c.done) }()
	t.Cleanup(func() {
		c.kill()
		if t.Failed() {
			t.Logf("--- %s\n%s", c.name, c.log.tail())
		}
	})
}

// Write takes the media a viewer gets.
func (c *command) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	if !c.last.IsZero() {
		c.longest = max(c.longest, now.Sub(c.last))
	}
	c.n, c.last = c.n+len(p), now
	if c.copyTo != nil {
		return c.copyTo.Write(p)
	}
	return len(p), nil
}

func (c *command) bytes() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.n
}

func (c *command) resetGap() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.longest = 0
}

// gap is the longest time without media since resetGap, and whether the process still runs.
// moq reconnects by itself; it logs two lines for each session.
func (c *command) gap() (time.Duration, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return max(c.longest, time.Since(c.last)), !c.exited() && strings.Count(c.log.String(), " connected ") <= 2
}

func (c *command) waitBytes(t *testing.T) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); c.bytes() == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("no picture: %s", c.log.tail())
		}
	}
}

func (c *command) exited() bool {
	select {
	case <-c.done:
		return true
	default:
		return false
	}
}

func (c *command) signal(sig syscall.Signal) {
	if err := syscall.Kill(-c.cmd.Process.Pid, sig); err != nil && !errors.Is(err, syscall.ESRCH) {
		panic(err)
	}
}

func (c *command) kill() { c.signal(syscall.SIGKILL); <-c.done }

func (c *command) stop() {
	c.signal(syscall.SIGTERM)
	select {
	case <-c.done:
	case <-time.After(3 * time.Second):
		c.kill()
	}
}

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

func (l *lockedBuffer) tail() string {
	s := l.String()
	return s[max(0, len(s)-3000):]
}

func waitHTTP(t *testing.T, address string) {
	t.Helper()
	for deadline := time.Now().Add(15 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		res, err := http.Get(address)
		if err == nil {
			res.Body.Close()
			if res.StatusCode == http.StatusOK {
				return
			}
		}
		if time.Now().After(deadline) {
			u, _ := url.Parse(address)
			t.Fatalf("%s does not answer: %v", u.Host, err)
		}
	}
}

func load() string {
	raw, _ := os.ReadFile("/proc/loadavg")
	fields := strings.Fields(string(raw))
	if len(fields) == 0 {
		return "unknown"
	}
	return fields[0]
}
