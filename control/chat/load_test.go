package chat_test

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/chat/internal/crowd"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

// loadSetting reads a number from CHAT_LOAD_<name>.
func loadSetting(t *testing.T, name string, fallback int) int {
	t.Helper()
	value := os.Getenv("CHAT_LOAD_" + name)
	if value == "" {
		return fallback
	}
	n, err := strconv.Atoi(value)
	if err != nil || n < 0 {
		t.Fatalf("CHAT_LOAD_%s %q: need a number", name, value)
	}
	return n
}

// TestLoad sends messages to one channel whose viewers are spread over several gateways, with the
// default limits and batching, and times each delivery from the sender's call to each viewer's
// receipt. `make load-chat` runs it; deploy/chat/README.md lists its settings.
func TestLoad(t *testing.T) {
	if os.Getenv("CHAT_LOAD") == "" {
		t.Skip("a minute of load; run with make load-chat")
	}
	connections := loadSetting(t, "CONNECTIONS", 1000)
	gateways := loadSetting(t, "GATEWAYS", 2)
	rate := loadSetting(t, "RATE", 50)
	duration := time.Duration(loadSetting(t, "SECONDS", 60)) * time.Second
	joinRate := loadSetting(t, "JOIN_RATE", 2000)
	signedIn := loadSetting(t, "SIGNED_IN", 0)
	minDelay := time.Duration(loadSetting(t, "MIN_DELAY_MS", 500)) * time.Millisecond
	host := cmp.Or(os.Getenv("CHAT_LOAD_LISTEN"), "127.0.0.1")
	remoteDir := cmp.Or(os.Getenv("CHAT_LOAD_DIR"), "/tmp")
	total := rate * int(duration/time.Second)

	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Minute+2*duration+time.Duration(connections/joinRate)*time.Second)
	defer cancel()
	s := startStackOn(ctx, t, chat.Config{}, host, gateways, gateways+1)
	addrs := s.slots[:gateways]
	// With CHAT_LOAD_FRONT the viewers come through the web front, which may open that many files.
	var front *exec.Cmd
	if files := loadSetting(t, "FRONT", 0); files > 0 {
		caddy := os.Getenv("CADDY_BIN")
		if caddy == "" {
			t.Fatal("CHAT_LOAD_FRONT needs CADDY_BIN")
		}
		// Room for everyone, because this measures what the front can carry.
		room := []string{fmt.Sprintf("CHAT_SHARE=%d", connections)}
		front = startFront(ctx, t, s.slots[gateways], addrs, room, "prlimit", fmt.Sprintf("--nofile=%d:%d", files, files), caddy)
		addrs = s.slots[gateways:]
	}

	// Each account sends half a message a second, under the per-user limit.
	const channel = "chat:load"
	senders := make([]*member, 2*rate)
	for i := range senders {
		senders[i] = connect(t, s.gateways[i%gateways], viewer(fmt.Sprintf("sender%d", i)), channel)
	}

	// The viewers on other machines, and the rest here.
	program := filepath.Join(t.TempDir(), "chatcrowd")
	build := exec.Command("go", "build", "-o", program, "./cmd/chatcrowd")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build chatcrowd: %v\n%s", err, out)
	}
	type machine struct {
		name  string
		count int
		cmd   *exec.Cmd
	}
	var machines []machine
	here := connections
	for _, entry := range strings.Fields(os.Getenv("CHAT_LOAD_HOSTS")) {
		name, count, _ := strings.Cut(entry, "=")
		n, err := strconv.Atoi(count)
		if err != nil || n < 1 || n > here {
			t.Fatalf("CHAT_LOAD_HOSTS %q: need <ssh host>=<connections>, no more than all", entry)
		}
		here -= n
		out, err := exec.Command("ssh", name, fmt.Sprintf("mkdir -p '%s' && mktemp -d '%[1]s/chatcrowd.XXXXXX'", remoteDir)).Output()
		if err != nil {
			t.Fatalf("ssh %s: %v", name, err)
		}
		dir := strings.TrimSpace(string(out))
		t.Cleanup(func() { _ = exec.Command("ssh", name, "rm -rf '"+dir+"'").Run() })
		if out, err := exec.Command("scp", "-q", program, name+":"+dir+"/chatcrowd").CombinedOutput(); err != nil {
			t.Fatalf("scp to %s: %v\n%s", name, err, out)
		}
		machines = append(machines, machine{name, n, exec.Command("ssh", name, "'"+dir+"/chatcrowd'")})
	}
	if here > 0 {
		machines = append(machines, machine{"this machine", here, exec.Command(program)})
	}
	var crowds []*crowd.Process
	for i, m := range machines {
		m.cmd.Stderr = os.Stderr
		options := crowd.Options{
			Gateways: addrs, Channel: channel, Connections: m.count, JoinRate: max(1, joinRate*m.count/connections),
			MinDelay: minDelay, MaxDelay: 20 * time.Second,
		}
		for n := range signedIn * m.count / connections {
			name := fmt.Sprintf("viewer%d-%d", i, n)
			token, err := chattoken.Sign(secret, "user-"+name, chattoken.Identity{Name: name, Role: "viewer"}, time.Now().Add(time.Hour))
			if err != nil {
				t.Fatal(err)
			}
			options.Tokens = append(options.Tokens, token)
		}
		p, err := crowd.Launch(m.cmd, options)
		if err != nil {
			t.Fatalf("%s: %v", m.name, err)
		}
		t.Cleanup(p.Close)
		crowds = append(crowds, p)
	}
	var each []crowd.Report // The last reports, one for each machine.
	ask := func(request crowd.Request) (joined int, report crowd.Report) {
		t.Helper()
		each = nil
		for _, p := range crowds {
			reply, err := p.Ask(request)
			if err != nil {
				t.Fatal(err)
			}
			joined += reply.Joined
			if reply.Report != nil {
				report.Add(*reply.Report)
				each = append(each, *reply.Report)
			}
		}
		return joined, report
	}
	// What a gateway takes with nobody on it is not a cost of its connections.
	var empty float64
	for _, p := range s.processes {
		empty += readUsage(t, p.Process.Pid).residentMB
	}
	joining := time.Now()
	for joined := 0; joined < connections; joined, _ = ask(crowd.Request{}) {
		if ctx.Err() != nil || time.Since(joining) > time.Minute+time.Duration(connections/joinRate)*time.Second {
			_, report := ask(crowd.Request{Report: true})
			if front != nil {
				// The front serves the whole site, so this is what everyone else gets now.
				client := http.Client{Timeout: 5 * time.Second, Transport: &http.Transport{DisableKeepAlives: true}}
				res, err := client.Get("http://" + s.slots[gateways] + "/")
				if err == nil {
					_ = res.Body.Close()
				}
				t.Logf("a new visitor of the site meanwhile: %v", err)
			}
			t.Fatalf("%d of %d connections joined: %s", joined, connections, report.FirstError)
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Logf("%d connections (%d signed in) on %d gateways after %v, load average %s", connections, signedIn, gateways,
		time.Since(joining).Round(100*time.Millisecond), loadAverage())
	for i, p := range crowds {
		wrong, err := p.SetClock()
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("%s: %d connections, clock known to %v", machines[i].name, machines[i].count, wrong.Round(time.Microsecond))
	}

	// An idle spell first, for what the connections cost by themselves.
	usage := func() []processUsage {
		var all []processUsage
		for _, p := range s.processes {
			all = append(all, readUsage(t, p.Process.Pid))
		}
		return append(all, readUsage(t, os.Getpid()))
	}
	idle := time.Now()
	before := usage()
	time.Sleep(10 * time.Second)
	reportUsage(t, "idle", before, usage(), time.Since(idle), empty, connections)

	ask(crowd.Request{Start: true})
	before = usage()
	var frontBefore processUsage
	if front != nil {
		frontBefore = readUsage(t, front.Process.Pid)
	}
	start := time.Now()
	// send returns how many of the messages the chat service refused or never answered, and one
	// reason.
	send := func(count int) (failed int, reason error) {
		var sending sync.WaitGroup
		var mu sync.Mutex
		ticker := time.NewTicker(time.Second / time.Duration(rate))
		defer ticker.Stop()
		for i := range count {
			<-ticker.C
			sending.Go(func() {
				text := strconv.FormatInt(time.Now().UnixNano(), 10)
				if err := senders[i%len(senders)].call(ctx, t, "chat:send", map[string]any{"text": text}, nil); err != nil {
					mu.Lock()
					failed, reason = failed+1, err
					mu.Unlock()
				}
			})
		}
		sending.Wait()
		return failed, reason
	}
	if failed, reason := send(total); failed > 0 {
		t.Errorf("%d of %d messages were not sent: %v", failed, total, reason)
	}
	took := time.Since(start)
	reportUsage(t, "busy", before, usage(), took, empty, connections)
	if front != nil {
		after := readUsage(t, front.Process.Pid)
		t.Logf("busy: the web front: %.0f MB, %.2f CPUs", after.residentMB, (after.cpu-frontBefore.cpu).Seconds()/took.Seconds())
	}
	// The last batch may still be on its way. Lost messages never come, so this gives up.
	time.Sleep(time.Second)
	_, r := ask(crowd.Request{Report: true})
	for waited := time.Now(); r.Totals[total] != connections && time.Since(waited) < 15*time.Second; {
		time.Sleep(time.Second)
		_, r = ask(crowd.Request{Report: true})
	}
	if r.Latency.Count() == 0 {
		t.Fatal("nothing was delivered")
	}
	per := func(n int64) float64 { return float64(n) / float64(connections) }
	t.Logf("sent %d messages in %v (%.1f a second), on %d CPUs, load average %s", total, took.Round(time.Millisecond),
		float64(total)/took.Seconds(), runtime.NumCPU(), loadAverage())
	t.Logf("per connection: %.1f delivered (%.1f a second), %.1f dropped, %.1f frames, %.1f KB (%.1f KB a second)",
		per(r.Delivered), per(r.Delivered)/took.Seconds(), per(r.Dropped), per(r.Frames), per(r.Bytes)/1e3, per(r.Bytes)/1e3/took.Seconds())
	t.Logf("connections that accounted for all %d messages: %d; different streams received: %d; connections lost: %d",
		total, r.Totals[total], len(r.Streams), r.Lost)
	t.Logf("delivery, %d samples: %s", r.Latency.Count(), percentiles(r.Latency))
	t.Logf("the viewers used %.1f CPUs", r.CPU.Seconds()/took.Seconds())
	if len(machines) > 1 {
		// A machine, or the way to it, that cannot keep up spoils the whole.
		for i, m := range each {
			t.Logf("%s: %d of %d connections accounted for every message, %d lost; %s", machines[i].name, m.Totals[total],
				machines[i].count, m.Lost, percentiles(m.Latency))
		}
	}
	if out := os.Getenv("CHAT_LOAD_OUT"); out != "" {
		ms := func(q float64) float64 { return float64(r.Latency.At(q).Microseconds()) / 1000 }
		text, _ := json.MarshalIndent(map[string]any{
			"connections": connections, "gateways": gateways, "rate": rate, "sent": total,
			"complete": r.Totals[total], "lost": r.Lost, "streams": len(r.Streams),
			"deliveryMs":           map[string]float64{"p50": ms(0.5), "p95": ms(0.95), "p99": ms(0.99), "max": ms(1)},
			"kbitPerConnection":    per(r.Bytes) * 8 / 1e3 / took.Seconds(),
			"loadAverage":          loadAverage(),
			"deliveredAConnection": per(r.Delivered),
		}, "", "  ")
		if err := os.WriteFile(out, append(text, '\n'), 0o600); err != nil {
			t.Error(err)
		}
	}
	if p99 := r.Latency.At(0.99); p99 > maxDelivery {
		t.Errorf("p99 delivery %v, want at most %v", p99, maxDelivery)
	}
	if r.Totals[total] != connections || len(r.Streams) != 1 || r.Lost > 0 {
		t.Errorf("%d of %d connections accounted for every message, in %d different streams: %s",
			r.Totals[total], connections, len(r.Streams), r.FirstError)
	}

	if os.Getenv("CHAT_LOAD_KILL") == "" {
		return
	}
	// One gateway dies while messages go on, and its viewers come back on the others.
	if gateways < 2 {
		t.Fatal("CHAT_LOAD_KILL needs two gateways or more")
	}
	ask(crowd.Request{Start: true})
	// The senders stay off the gateway that dies.
	kept := senders[:0:0]
	for i, m := range senders {
		if i%gateways != gateways-1 {
			kept = append(kept, m)
		}
	}
	senders = kept
	before = usage()[:gateways-1]
	before = append(before, readUsage(t, os.Getpid()))
	start = time.Now()
	calls := s.nc.Stats()
	time.AfterFunc(5*time.Second, func() { _ = s.processes[gateways-1].Process.Signal(syscall.SIGKILL) })
	failed, reason := send(rate * 30)
	took = time.Since(start)
	s.processes = s.processes[:gateways-1]
	reportUsage(t, "a gateway died", before, usage(), took, empty*float64(gateways-1)/float64(gateways), connections)
	sent := s.nc.Stats()
	for joined := 0; joined < connections; joined, _ = ask(crowd.Request{}) {
		if time.Since(start) > 90*time.Second {
			t.Errorf("only %d of %d connections are back", joined, connections)
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	// The last batch may still be on its way here too.
	_, r = ask(crowd.Request{Report: true})
	for waited := time.Now(); len(r.Streams) > 1 && time.Since(waited) < 15*time.Second; {
		time.Sleep(time.Second)
		_, r = ask(crowd.Request{Report: true})
	}
	t.Logf("a gateway died: %d connections lost, %d attempts refused, %d histories failed (%s)", r.Lost, r.Refused, r.HistoryFailed, r.FirstError)
	t.Logf("%d of %d messages were not sent (%v)", failed, rate*30, reason)
	t.Logf("back with history on another gateway: %s", percentiles(r.Back))
	t.Logf("from the last message seen to the oldest in that history: %s", percentiles(r.Gap))
	t.Logf("history call: %s", percentiles(r.History))
	t.Logf("chat service to NATS: %d messages out, %d in", sent.OutMsgs-calls.OutMsgs, sent.InMsgs-calls.InMsgs)
	t.Logf("delivery meanwhile, %d samples: %s", r.Latency.Count(), percentiles(r.Latency))
	if path := os.Getenv("CHAT_LOAD_REPORT"); path != "" {
		// tools/chaos reads it.
		report, err := json.Marshal(map[string]any{
			"connections": r.Connections, "open": r.Open, "lost": r.Lost, "back": r.Back, "gap": r.Gap,
			"unsent": failed, "streams": len(r.Streams),
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, report, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if len(r.Streams) != 1 {
		t.Errorf("the connections that stayed received %d different streams: %v", len(r.Streams), r.Streams)
	}
}

func percentiles(h crowd.Histogram) string {
	return fmt.Sprintf("p50 %v, p95 %v, p99 %v, p99.9 %v, max %v", h.At(0.5), h.At(0.95), h.At(0.99), h.At(0.999), h.At(1))
}

// processUsage is one process's memory now and processor time so far.
type processUsage struct {
	residentMB float64
	cpu        time.Duration
}

func readUsage(t *testing.T, pid int) processUsage {
	t.Helper()
	status, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		t.Logf("no process figures: %v", err)
		return processUsage{}
	}
	var u processUsage
	for line := range strings.Lines(string(status)) {
		if rest, ok := strings.CutPrefix(line, "VmRSS:"); ok {
			kb, _ := strconv.Atoi(strings.Fields(rest)[0])
			u.residentMB = float64(kb) / 1000
		}
	}
	stat, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return u
	}
	// Fields 14 and 15, counted after the name, which may hold spaces; in hundredths of a second.
	fields := strings.Fields(string(stat[strings.LastIndexByte(string(stat), ')')+1:]))
	for _, field := range fields[11:13] {
		ticks, _ := strconv.Atoi(field)
		u.cpu += time.Duration(ticks) * 10 * time.Millisecond
	}
	return u
}

// reportUsage logs what each gateway, and this process, used in between. The last entry is this
// process: the chat service, and the clients that send. The gateways took empty megabytes in all
// before anyone joined.
func reportUsage(t *testing.T, when string, before, after []processUsage, took time.Duration, empty float64, connections int) {
	t.Helper()
	memory, cpus := -empty, 0.0
	last := len(after) - 1
	for i := range last {
		used := (after[i].cpu - before[i].cpu).Seconds() / took.Seconds()
		t.Logf("%s: gateway %d: %.0f MB, %.2f CPUs", when, i+1, after[i].residentMB, used)
		memory, cpus = memory+after[i].residentMB, cpus+used
	}
	tens := float64(connections) / 10_000
	t.Logf("%s: all gateways, for each 10,000 connections: %.0f MB above an empty one, %.2f CPUs", when, memory/tens, cpus/tens)
	t.Logf("%s: chat service and senders: %.0f MB, %.2f CPUs", when, after[last].residentMB,
		(after[last].cpu-before[last].cpu).Seconds()/took.Seconds())
}

func loadAverage() string {
	data, _ := os.ReadFile("/proc/loadavg")
	fields := strings.Fields(string(data))
	return strings.Join(fields[:min(3, len(fields))], " ")
}
