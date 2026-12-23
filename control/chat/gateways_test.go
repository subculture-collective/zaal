package chat_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nats-io/nats.go"

	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/chat/internal/crowd"
)

// TestThreeGateways spreads one channel's viewers over two gateways, adds a third while they are
// connected, and takes it away again. `make load-chat` does the same with many more viewers.
func TestThreeGateways(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	s := startStackOn(ctx, t, unlimited, "127.0.0.1", 2, 3)
	const channel = "chat:shard.hang"
	watch := func(connections int) *crowd.Crowd {
		t.Helper()
		var addrs []string
		for _, url := range s.gateways {
			addrs = append(addrs, strings.TrimSuffix(strings.TrimPrefix(url, "ws://"), "/connection/websocket"))
		}
		viewers, err := crowd.Open(crowd.Options{
			Gateways: addrs, Channel: channel, Connections: connections, JoinRate: 1000,
			MinDelay: 100 * time.Millisecond, MaxDelay: time.Second,
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(viewers.Close)
		joined(ctx, t, viewers, connections)
		return viewers
	}
	first := watch(40)
	mod := join(ctx, t, s.gateways[0], moderator("mod"), channel)
	alice := join(ctx, t, s.gateways[1], viewer("alice"), channel)

	// The third gateway, and viewers on all three.
	s.addGateway()
	second := watch(30)

	// What the chat service publishes, before any gateway has it.
	var batched, deletes atomic.Int64
	sub, err := s.nc.Subscribe("chat.shard.hang", func(m *nats.Msg) {
		var batch chat.Batch
		if err := json.Unmarshal(m.Data, &batch); err != nil {
			t.Error(err)
		}
		if batch.Type == "delete" {
			deletes.Add(1)
		}
		batched.Add(int64(len(batch.Messages)))
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = sub.Unsubscribe() }()
	if err := s.nc.Flush(); err != nil {
		t.Fatal(err)
	}

	first.Start()
	second.Start()
	const messages = 20
	var last chat.Message
	for range messages {
		last = alice.send(ctx, t, "hello")
		time.Sleep(20 * time.Millisecond) // So that they make several batches.
	}
	for range messages {
		mod.next(ctx, t)
	}
	mod.rpc(ctx, t, "chat:delete", map[string]any{"id": last.ID}, nil)
	mod.nextEvent(ctx, t)

	// Every viewer got the same publications in the same order, the deletion among them.
	var report crowd.Report
	waitFor(ctx, t, "the same stream on every gateway", func() error {
		report = first.Report()
		report.Add(second.Report())
		if report.Totals[messages] != 70 || len(report.Streams) != 1 {
			return fmt.Errorf("messages received %v, streams %v", report.Totals, report.Streams)
		}
		return nil
	})
	if report.Lost > 0 {
		t.Errorf("%d viewers were disconnected when a gateway was added", report.Lost)
	}
	if batched.Load() != messages || deletes.Load() != 1 {
		t.Errorf("the chat service published %d messages and %d deletions, want %d and 1", batched.Load(), deletes.Load(), messages)
	}

	// The third gateway dies. Its viewers come back on the others, and nobody else notices.
	first.Start()
	second.Start()
	if err := s.processes[2].Process.Kill(); err != nil {
		t.Fatal(err)
	}
	waitFor(ctx, t, "every viewer back", func() error {
		if back := second.Report().Back.Count(); back != 10 {
			return fmt.Errorf("%d viewers are back, want 10", back)
		}
		return nil
	})
	joined(ctx, t, second, 30)
	alice.send(ctx, t, "still here")
	waitFor(ctx, t, "a message on both gateways left", func() error {
		report = first.Report()
		report.Add(second.Report())
		if report.Delivered != 70 {
			return fmt.Errorf("%d deliveries, want 70", report.Delivered)
		}
		return nil
	})
	if report.Lost != 10 || report.HistoryFailed > 0 {
		t.Errorf("%d viewers lost their gateway, want 10; %d histories failed", report.Lost, report.HistoryFailed)
	}
	if got := join(ctx, t, s.gateways[0], guest(), channel).history(ctx, t); len(got.Messages) != messages || len(got.Deleted) != 1 {
		t.Errorf("history has %d messages and %d deletions, want %d and 1", len(got.Messages), len(got.Deleted), messages)
	}
}

// joined waits until every viewer has the channel and its history.
func joined(ctx context.Context, t *testing.T, viewers *crowd.Crowd, want int) {
	t.Helper()
	waitFor(ctx, t, "the viewers", func() error {
		if n := viewers.Joined(); n != want {
			return fmt.Errorf("%d of %d joined: %s", n, want, viewers.Report().FirstError)
		}
		return nil
	})
}

// TestFrontSpreadsChat runs the web front as deploy/tv installs it for several chat gateways. It
// needs the Caddy that deploy/tv/install.sh pins, named by CADDY_BIN.
func TestFrontSpreadsChat(t *testing.T) {
	caddy := os.Getenv("CADDY_BIN")
	if caddy == "" {
		t.Skip("set CADDY_BIN to check the web front")
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	// The fourth slot is the front's.
	s := startStackOn(ctx, t, unlimited, "127.0.0.1", 2, 4)
	gateway := func(i int) string { return s.slots[i] }

	front := s.slots[3]
	// The third gateway is not running yet.
	startFront(ctx, t, front, s.slots[:3], nil, caddy)

	const channel = "chat:front.hang"
	watch := func(connections int) *crowd.Crowd {
		viewers, err := crowd.Open(crowd.Options{
			Gateways: []string{front}, Channel: channel, Connections: connections, JoinRate: 200,
			MinDelay: 100 * time.Millisecond, MaxDelay: time.Second,
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(viewers.Close)
		joined(ctx, t, viewers, connections)
		return viewers
	}
	// spread waits until every viewer is counted, and says how many each gateway has: 20, or a few
	// more or less, because viewers who come at the same moment do not see each other. The gateways
	// count their clients every ten seconds.
	spread := func() []int {
		t.Helper()
		var on []int
		waitFor(ctx, t, "about 20 viewers on each gateway", func() error {
			on = nil
			total := 0
			for i := range s.gateways {
				on = append(on, metric(t, "http://"+gateway(i)+"/metrics", "centrifugo_node_num_clients"))
				total += on[i]
			}
			if total != 20*len(on) || slices.Min(on) < 15 {
				return fmt.Errorf("they have %d", on)
			}
			return nil
		})
		return on
	}

	first := watch(40)
	if refused := first.Report().Refused; refused > 0 {
		t.Errorf("%d connections were refused with one gateway missing", refused)
	}
	spread()
	s.addGateway()
	time.Sleep(5 * time.Second) // The front leaves a gateway that refused alone for that long.
	second := watch(20)
	dying := int64(spread()[1])
	if lost := first.Report().Lost; lost > 0 {
		t.Errorf("%d viewers lost their connection when a gateway was added", lost)
	}

	if err := s.processes[1].Process.Kill(); err != nil {
		t.Fatal(err)
	}
	waitFor(ctx, t, "viewers of the dead gateway", func() error {
		if back := first.Report().Back.Count() + second.Report().Back.Count(); back != dying {
			return fmt.Errorf("%d are back, want %d", back, dying)
		}
		return nil
	})
	if refused := first.Report().Refused + second.Report().Refused; refused > 0 {
		t.Errorf("%d connections were refused after a gateway died", refused)
	}
}

// TestFrontStaysUpWhenChatIsFull fills chat behind a front that may open few files, and visits the
// site.
func TestFrontStaysUpWhenChatIsFull(t *testing.T) {
	caddy := os.Getenv("CADDY_BIN")
	if caddy == "" {
		t.Skip("set CADDY_BIN to check the web front")
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	s := startStackOn(ctx, t, unlimited, "127.0.0.1", 2, 3)
	front := s.slots[2]
	// Two gateways with room for 40 each take 160 files. All 240 viewers would take 480.
	startFront(ctx, t, front, s.slots[:2], []string{"CHAT_SHARE=40"}, "prlimit", "--nofile=400:400", caddy)

	watch := func(connections int) *crowd.Crowd {
		viewers, err := crowd.Open(crowd.Options{
			Gateways: []string{front}, Channel: "chat:full.hang", Connections: connections, JoinRate: 400,
			MinDelay: 100 * time.Millisecond, MaxDelay: time.Second,
		})
		if err != nil {
			t.Fatal(err)
		}
		return viewers
	}
	first := watch(80)
	joined(ctx, t, first, 80)
	second := watch(160)
	t.Cleanup(second.Close)
	waitFor(ctx, t, "viewers without a place", func() error {
		if refused := second.Report().Refused; refused < 320 {
			return fmt.Errorf("%d attempts were refused", refused)
		}
		return nil
	})
	if n := second.Joined(); n > 0 {
		t.Errorf("%d viewers joined a full chat", n)
	}
	if got := second.Report().FirstError; !strings.Contains(got, "503") {
		t.Errorf("a viewer without a place got %q", got)
	}

	// A new visitor, each time on a connection of their own.
	visitor := http.Client{Timeout: time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
	for range 20 {
		for _, path := range []string{"/browse", "/api/directory", "/hls/full.hang/index.m3u8"} {
			res, err := visitor.Get("http://" + front + path)
			if err != nil {
				t.Fatalf("with chat full: %v", err)
			}
			_ = res.Body.Close()
			if res.StatusCode != http.StatusOK {
				t.Fatalf("with chat full, %s answers %d", path, res.StatusCode)
			}
		}
	}
	if lost := first.Report().Lost; lost > 0 {
		t.Errorf("%d viewers lost their place", lost)
	}

	// The places go to those who wait once they are free.
	first.Close()
	waitFor(ctx, t, "the viewers who waited", func() error {
		if n := second.Joined(); n < 80 {
			return fmt.Errorf("%d joined, want 80", n)
		}
		return nil
	})
}

// metric reads one gauge from a gateway.
func metric(t *testing.T, url, name string) int {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = res.Body.Close() }()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	for line := range strings.Lines(string(body)) {
		if fields := strings.Fields(line); len(fields) == 2 && strings.HasPrefix(fields[0], name) {
			value, err := strconv.ParseFloat(fields[1], 64)
			if err != nil {
				t.Fatal(err)
			}
			return int(value)
		}
	}
	t.Fatalf("no %s at %s", name, url)
	return 0
}

// startFront runs the web front as deploy/tv installs it on the address front, before these chat
// gateways, a page, and something that answers for controld and the packager. env is what the
// front's unit would set. command is Caddy, or something that runs it.
func startFront(ctx context.Context, t *testing.T, front string, gateways, env []string, command ...string) *exec.Cmd {
	t.Helper()
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "dist"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "dist/index.html"), []byte("the app"), 0o600); err != nil {
		t.Fatal(err)
	}
	others := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	t.Cleanup(others.Close)
	rest := strings.TrimPrefix(others.URL, "http://")
	host, _, err := net.SplitHostPort(front)
	if err != nil {
		t.Fatal(err)
	}
	files := map[string][]string{
		"front.Caddyfile": {
			"http://:4700", "http://:" + port(front), "bind @LAN_ADDRESS@", "bind " + host,
			"127.0.0.1:4705", gateways[0], "/etc/switch-tv/web/", dir + "/",
			"127.0.0.1:4701", rest, "/usr/local/lib/switch-tv/web", dir,
		},
	}
	if len(gateways) > 1 {
		files["chat-gateways.caddy"] = []string{"127.0.0.1:4761-4767", strings.Join(gateways[1:], " ")}
	}
	for from, replace := range files {
		text, err := os.ReadFile("../../deploy/tv/" + from)
		if err != nil {
			t.Fatal(err)
		}
		for i := 0; i < len(replace); i += 2 {
			if !strings.Contains(string(text), replace[i]) {
				t.Fatalf("%s does not name %s", from, replace[i])
			}
		}
		if err := os.WriteFile(filepath.Join(dir, from), []byte(strings.NewReplacer(replace...).Replace(string(text))), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	args := append(slices.Clone(command[1:]), "run", "--config", filepath.Join(dir, "front.Caddyfile"), "--adapter", "caddyfile")
	process := start(t, command[0], append([]string{"HOME=" + dir, "HLS_UPSTREAM=" + rest}, env...), args...)
	waitFor(ctx, t, "the front", func() error {
		conn, err := net.Dial("tcp", front)
		if err == nil {
			_ = conn.Close()
		}
		return err
	})
	return process
}
