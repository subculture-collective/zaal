package forward

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/delivery"
)

// process stands in for switch-tv-forward: it writes down what it was started with, and
// ends when its standard input does. `fail` beside it makes it fail at once.
const process = `#!/bin/sh
cd "${0%/*}"
echo "start $1 args=$# to=$FORWARD_TO from=$FORWARD_FROM token=$FORWARD_FROM_TOKEN key=$RELAY_SIGNING_KEY" >>log
[ -e fail ] && { echo "refused by the relay" >&2; exit 1; }
echo published
echo $$ >"pid-$1"
read -r _
echo "stop $1" >>log
`

// controld answers the supervisor and keeps its last report.
type controld struct {
	mu        sync.Mutex
	public    []string
	down      bool
	published []string
}

func (c *controld) set(public ...string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.public = append([]string{}, public...)
}

func (c *controld) setDown(down bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.down = down
}

func (c *controld) reported() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Sorted(slices.Values(c.published))
}

func (c *controld) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.down {
		http.Error(w, "down", http.StatusBadGateway)
		return
	}
	var req delivery.SyncRequest
	_ = json.NewDecoder(r.Body).Decode(&req)
	c.published = req.Published["other"]
	_ = json.NewEncoder(w).Encode(delivery.SyncReply{Broadcasts: c.public})
}

func TestSupervisor(t *testing.T) {
	dir := t.TempDir()
	bin, tokenFile := filepath.Join(dir, "forward"), filepath.Join(dir, "token")
	write := func(path, text string) {
		t.Helper()
		if err := os.WriteFile(path, []byte(text), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	write(bin, process)
	write(tokenFile, "first\n")
	// Our own secrets stay out of the process.
	t.Setenv("RELAY_SIGNING_KEY", "/secret/key")

	control := &controld{public: []string{}}
	server := httptest.NewServer(control)
	defer server.Close()
	s := &Supervisor{
		Relays:  []delivery.Relay{{ID: "other", Vendor: "other", URL: "https://other.example/{token}", PublishTokenFile: tokenFile}},
		Control: server.URL, From: "https://own.example", Bin: bin,
		Token: func(broadcast string) (string, error) { return "watch-" + broadcast, nil },
	}
	ctx, stop := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() { defer close(done); s.Run(ctx) }()

	lines := func(prefix string) []string {
		raw, _ := os.ReadFile(filepath.Join(dir, "log"))
		return slices.DeleteFunc(strings.Split(string(raw), "\n"), func(l string) bool { return !strings.HasPrefix(l, prefix) })
	}
	within := func(d time.Duration, what string, ok func() bool) time.Duration {
		t.Helper()
		start := time.Now()
		for !ok() {
			if time.Since(start) > d {
				t.Fatalf("not within %v: %s\n%s", d, what, strings.Join(lines(""), "\n"))
			}
			time.Sleep(10 * time.Millisecond)
		}
		return time.Since(start)
	}
	reports := func(want ...string) func() bool {
		return func() bool { return slices.Equal(control.reported(), want) }
	}

	control.set("alice.hang", "bob.hang")
	within(2*time.Second, "both published", reports("alice.hang", "bob.hang"))
	want := "start alice.hang args=1 to=https://other.example/first from=https://own.example token=watch-alice.hang key="
	if got := lines("start alice"); !slices.Equal(got, []string{want}) {
		t.Errorf("started %q, want %q", got, want)
	}

	// Made private, or offline: controld no longer lists it.
	control.set("bob.hang")
	within(2*time.Second, "alice's stream stopped", func() bool { return len(lines("stop alice.hang")) == 1 })
	within(2*time.Second, "controld told", reports("bob.hang"))
	if len(lines("stop bob.hang")) != 0 {
		t.Error("bob's stream stopped too")
	}

	// The process dies: another one, with the token there is now.
	write(tokenFile, "second")
	raw, err := os.ReadFile(filepath.Join(dir, "pid-bob.hang"))
	if err != nil {
		t.Fatal(err)
	}
	var pid int
	fmt.Sscan(string(raw), &pid)
	died, err := os.FindProcess(pid)
	if err != nil {
		t.Fatal(err)
	}
	_ = died.Kill()
	within(2*time.Second, "bob's stream again", func() bool { return len(lines("start bob.hang")) == 2 })
	if got := lines("start bob.hang")[1]; !strings.Contains(got, "to=https://other.example/second ") {
		t.Errorf("the second process has the old token: %s", got)
	}
	within(2*time.Second, "bob's stream published again", reports("bob.hang"))

	// Without an answer the last one holds for a while, and then nothing is published.
	control.setDown(true)
	within(answerHolds+2*time.Second, "bob's stream stopped", func() bool { return len(lines("stop bob.hang")) == 1 })
	control.setDown(false)
	within(2*time.Second, "bob's stream back", reports("bob.hang"))

	// A relay that refuses is asked less and less often.
	before := len(lines("start carol.hang"))
	write(filepath.Join(dir, "fail"), "")
	control.set("carol.hang")
	time.Sleep(5 * time.Second)
	if n := len(lines("start carol.hang")) - before; n < 2 || n > 5 {
		t.Errorf("%d starts in 5 s at a relay that refuses", n)
	}
	within(time.Second, "nothing published", reports())

	_ = os.Remove(filepath.Join(dir, "fail"))
	control.set("dave.hang")
	within(2*time.Second, "dave's stream", reports("dave.hang"))
	stop()
	within(stopTimeout, "the supervisor's end", func() bool {
		select {
		case <-done:
			return true
		default:
			return false
		}
	})
	if len(lines("stop dave.hang")) != 1 {
		t.Error("a process outlived the supervisor")
	}
}

// Without a token there is nothing to publish with, and the address says nothing of it.
func TestEnvironmentNeedsAToken(t *testing.T) {
	path := filepath.Join(t.TempDir(), "token")
	s := &Supervisor{From: "https://own.example"}
	relay := delivery.Relay{URL: "https://other.example/{token}", PublishTokenFile: path}
	if _, err := s.environment(relay, "alice.hang"); err == nil {
		t.Error("no file, no error")
	}
	if err := os.WriteFile(path, []byte("\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.environment(relay, "alice.hang"); err == nil {
		t.Error("an empty file, no error")
	}
	if err := os.WriteFile(path, []byte("a/b?c\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	env, err := s.environment(relay, "alice.hang")
	if err != nil || !slices.Contains(env, "FORWARD_TO=https://other.example/a%2Fb%3Fc") {
		t.Errorf("environment %v, %v", env, err)
	}
}
