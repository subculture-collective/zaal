// Package crowd holds many WebSocket connections to the chat gateways open at once, for the load
// test. A connection behaves as the web client does: it subscribes, reads the channel's history,
// answers pings, and comes back on another gateway when its own goes away. It is far cheaper than
// a client library, so that one machine can be tens of thousands of viewers: a parked connection
// holds no read buffer, and only the first connection to get a batch parses it. The others find it
// by its hash, so every delivery to every connection is still timed and counted.
package crowd

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"hash/maphash"
	"io"
	"maps"
	"math/rand/v2"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// Options say who joins what.
type Options struct {
	// Gateways are host:port addresses. Connection i starts on number i modulo their count.
	Gateways    []string `json:"gateways"`
	Channel     string   `json:"channel"`
	Connections int      `json:"connections"`
	// JoinRate is how many connect each second.
	JoinRate int `json:"join_rate"`
	// Tokens sign the first connections in; the others are guests.
	Tokens []string `json:"tokens"`
	// MinDelay and MaxDelay bound the wait before connecting again, as in centrifuge-js.
	MinDelay time.Duration `json:"min_delay"`
	MaxDelay time.Duration `json:"max_delay"`
}

// Report is what the crowd measured since Start.
type Report struct {
	Connections int `json:"connections"`
	// Open have joined and read the history.
	Open int `json:"open"`
	// Latency is of each message to each connection, from the time in its text.
	Latency Histogram `json:"latency"`
	// Totals counts the connections that stayed up by how many messages their batches
	// accounted for, delivered or dropped; Streams, by a digest of all they received, in order.
	Totals  map[int]int    `json:"totals"`
	Streams map[string]int `json:"streams"`
	// Delivered and Dropped are messages, over all connections.
	Delivered int64 `json:"delivered"`
	Dropped   int64 `json:"dropped"`
	// Frames and Bytes arrived, WebSocket headers included and TCP and IP left out.
	Frames int64 `json:"frames"`
	Bytes  int64 `json:"bytes"`
	// Lost connections went away; Refused are failed attempts to come back.
	Lost    int64 `json:"lost"`
	Refused int64 `json:"refused"`
	// Back is from losing a gateway to having the history from another, History one successful
	// read of it, HistoryFailed the reads that failed and were tried again. Gap is from the last
	// message a connection had before that to the oldest its history gave it, 0 when the two meet.
	Back          Histogram `json:"back"`
	Gap           Histogram `json:"gap"`
	History       Histogram `json:"history"`
	HistoryFailed int64     `json:"history_failed"`
	// FirstError is one reason for the failures above.
	FirstError string `json:"first_error,omitempty"`
	// CPU is what this process used.
	CPU time.Duration `json:"cpu"`
}

// Add merges another machine's report.
func (r *Report) Add(o Report) {
	r.Connections += o.Connections
	r.Open += o.Open
	r.Latency.Add(o.Latency)
	r.Back.Add(o.Back)
	r.Gap.Add(o.Gap)
	r.History.Add(o.History)
	if r.Totals == nil {
		r.Totals, r.Streams = map[int]int{}, map[string]int{}
	}
	for total, n := range o.Totals {
		r.Totals[total] += n
	}
	for digest, n := range o.Streams {
		r.Streams[digest] += n
	}
	r.Delivered += o.Delivered
	r.Dropped += o.Dropped
	r.Frames += o.Frames
	r.Bytes += o.Bytes
	r.Lost += o.Lost
	r.Refused += o.Refused
	r.HistoryFailed += o.HistoryFailed
	r.CPU += o.CPU
	if r.FirstError == "" {
		r.FirstError = o.FirstError
	}
}

// batch is a publication that some connection has parsed.
type batch struct {
	messages, dropped int
	sent              []int64 // Unix nanoseconds.
}

// Crowd is the open connections.
type Crowd struct {
	options Options
	members []*member
	seed    maphash.Seed
	batches sync.Map // hash of the publication → *batch
	// offset turns this machine's clock into the sender's.
	offset atomic.Int64

	latency, back, gap, history  recorder
	frames, bytes                atomic.Int64
	lost, refused, historyFailed atomic.Int64
	open                         atomic.Int64
	firstError                   atomic.Pointer[string]
	startCPU                     time.Duration
	pushPrefix                   []byte
	buffers                      sync.Pool
	closed                       chan struct{}
	running                      sync.WaitGroup
}

// Open starts connecting; Joined says how many have.
func Open(options Options) (*Crowd, error) {
	if len(options.Gateways) == 0 || options.Connections < 1 || options.JoinRate < 1 {
		return nil, errors.New("crowd: need gateways, connections and a join rate")
	}
	c := &Crowd{
		options:    options,
		seed:       maphash.MakeSeed(),
		pushPrefix: []byte(`{"push":{"channel":"` + options.Channel + `","pub":{"data":`),
		buffers:    sync.Pool{New: func() any { b := make([]byte, 64<<10); return &b }},
		closed:     make(chan struct{}),
	}
	for i := range options.Connections {
		m := &member{crowd: c, gateway: i % len(options.Gateways), number: i}
		if i < len(options.Tokens) {
			m.token = options.Tokens[i]
		}
		c.members = append(c.members, m)
	}
	c.running.Go(func() {
		started := time.Now()
		for i, m := range c.members {
			due := started.Add(time.Duration(i) * time.Second / time.Duration(options.JoinRate))
			if !c.sleep(time.Until(due)) {
				return
			}
			c.running.Go(m.run)
		}
	})
	return c, nil
}

// Joined is how many connections are in the channel and have its history.
func (c *Crowd) Joined() int { return int(c.open.Load()) }

// SetOffset sets how far the sender's clock is ahead of this machine's.
func (c *Crowd) SetOffset(d time.Duration) { c.offset.Store(int64(d)) }

// Start measures from now on. Nothing may be on its way to the connections.
func (c *Crowd) Start() {
	for _, r := range []*recorder{&c.latency, &c.back, &c.gap, &c.history} {
		r.reset()
	}
	for _, n := range []*atomic.Int64{&c.frames, &c.bytes, &c.lost, &c.refused, &c.historyFailed} {
		n.Store(0)
	}
	for _, m := range c.members {
		m.mu.Lock()
		m.delivered, m.dropped, m.digest, m.interrupted = 0, 0, 0, false
		m.mu.Unlock()
	}
	c.startCPU = CPU()
}

// Report is the measurements since Start.
func (c *Crowd) Report() Report {
	r := Report{
		Connections: len(c.members), Open: c.Joined(),
		Latency: c.latency.read(), Back: c.back.read(), Gap: c.gap.read(), History: c.history.read(),
		Totals: map[int]int{}, Streams: map[string]int{},
		Frames: c.frames.Load(), Bytes: c.bytes.Load(),
		Lost: c.lost.Load(), Refused: c.refused.Load(), HistoryFailed: c.historyFailed.Load(),
		CPU: CPU() - c.startCPU,
	}
	for _, m := range c.members {
		m.mu.Lock()
		r.Delivered += int64(m.delivered)
		r.Dropped += int64(m.dropped)
		if !m.interrupted {
			r.Totals[m.delivered+m.dropped]++
			r.Streams[strconv.FormatUint(m.digest, 16)]++
		}
		m.mu.Unlock()
	}
	if err := c.firstError.Load(); err != nil {
		r.FirstError = *err
	}
	return r
}

// Close drops every connection.
func (c *Crowd) Close() {
	close(c.closed)
	for _, m := range c.members {
		m.mu.Lock()
		if m.conn != nil {
			_ = m.conn.Close()
		}
		m.mu.Unlock()
	}
	c.running.Wait()
}

func (c *Crowd) failed(err error) {
	text := err.Error()
	c.firstError.CompareAndSwap(nil, &text)
}

// sleep reports false when the crowd closed first.
func (c *Crowd) sleep(d time.Duration) bool {
	select {
	case <-c.closed:
		return false
	case <-time.After(max(0, d)):
		return true
	}
}

// parse reads a publication once for all connections that get it.
func (c *Crowd) parse(data []byte) *batch {
	key := maphash.Bytes(c.seed, data)
	if known, ok := c.batches.Load(key); ok {
		return known.(*batch)
	}
	var got struct {
		Type     string `json:"type"`
		Dropped  int    `json:"dropped"`
		Messages []struct {
			Text string `json:"text"`
		} `json:"messages"`
	}
	b := &batch{}
	// The prefix is off and the push's closing braces are not, so this reads one value only.
	if err := json.NewDecoder(bytes.NewReader(data)).Decode(&got); err != nil {
		c.failed(fmt.Errorf("publication %q: %w", data, err))
	}
	if got.Type == "batch" {
		b.messages, b.dropped = len(got.Messages), got.Dropped
		for _, m := range got.Messages {
			// A message that is not the load's own has no time in it.
			if sent, err := strconv.ParseInt(m.Text, 10, 64); err == nil {
				b.sent = append(b.sent, sent)
			}
		}
	}
	known, _ := c.batches.LoadOrStore(key, b)
	return known.(*batch)
}

// member is one connection, and those that replace it.
type member struct {
	crowd   *Crowd
	number  int
	gateway int
	token   string

	mu                 sync.Mutex
	conn               *net.TCPConn
	delivered, dropped int
	digest             uint64
	interrupted        bool

	// Only the connection's goroutine uses these.
	partial   []byte
	joined    bool
	asked     time.Time
	lostAt    time.Time
	newest    int64 // of the messages it had, Unix nanoseconds; lastSeen before it was lost.
	lastSeen  int64
	retryAt   time.Time // When to ask for the history again; zero if not waiting to.
	requestID int
}

// Replies to the first requests of a connection, which are always the same.
const (
	connectID = iota + 1
	subscribeID
	firstID // of the history calls
)

func (m *member) run() {
	c := m.crowd
	for attempt := 0; ; attempt++ {
		err := m.stay()
		select {
		case <-c.closed:
			return
		default:
		}
		c.failed(err)
		if m.joined {
			m.joined, attempt, m.lostAt, m.lastSeen = false, 0, time.Now(), m.newest
			c.open.Add(-1)
			c.lost.Add(1)
		} else {
			c.refused.Add(1)
		}
		m.mu.Lock()
		m.interrupted = true
		m.mu.Unlock()
		// What the balancer in front of the gateways does with a dead one.
		m.gateway = (m.gateway + 1 + rand.IntN(max(1, len(c.options.Gateways)-1))) % len(c.options.Gateways)
		if !c.sleep(backoff(attempt, c.options.MinDelay, c.options.MaxDelay)) {
			return
		}
	}
}

// backoff is centrifuge-js's.
func backoff(step int, shortest, longest time.Duration) time.Duration {
	spread := min(longest, shortest<<min(step, 16))
	return min(longest, shortest+time.Duration(rand.Int64N(int64(spread)+1)))
}

// silence is longer than the gateway leaves between its pings.
const silence = 40 * time.Second

// stay connects, joins the channel and reads until the connection ends.
func (m *member) stay() error {
	c := m.crowd
	addr := c.options.Gateways[m.gateway]
	dialer := net.Dialer{Timeout: 5 * time.Second}
	// One address has too few ports to hold more than about 28,000 connections to one gateway.
	// Loopback has more addresses. The first is left to the servers' connections to each other.
	if strings.HasPrefix(addr, "127.") {
		dialer.LocalAddr = &net.TCPAddr{IP: net.IPv4(127, 0, 0, byte(2+m.number/20000))}
		// IP_BIND_ADDRESS_NO_PORT: without it, a port taken here is taken for the servers too.
		dialer.Control = func(_, _ string, conn syscall.RawConn) error {
			return conn.Control(func(fd uintptr) { _ = syscall.SetsockoptInt(int(fd), syscall.IPPROTO_IP, 0x18, 1) })
		}
	}
	opened, err := dialer.Dial("tcp", addr)
	if err != nil {
		return err
	}
	conn := opened.(*net.TCPConn)
	defer func() { _ = conn.Close() }()
	m.mu.Lock()
	m.conn = conn
	m.mu.Unlock()
	select {
	case <-c.closed:
		return net.ErrClosed
	default:
	}
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	if err := handshake(conn, addr); err != nil {
		return err
	}
	m.partial, m.requestID, m.retryAt = nil, firstID, time.Time{}
	connect := map[string]any{}
	if m.token != "" {
		connect["token"] = m.token
	}
	if err := m.send(map[string]any{"id": connectID, "connect": connect}); err != nil {
		return err
	}
	raw, err := conn.SyscallConn()
	if err != nil {
		return err
	}
	for {
		deadline := time.Now().Add(silence)
		if !m.retryAt.IsZero() && m.retryAt.Before(deadline) {
			deadline = m.retryAt
		}
		_ = conn.SetReadDeadline(deadline)
		buffer, n, err := m.read(raw)
		at := time.Now()
		if errors.Is(err, os.ErrDeadlineExceeded) && !m.retryAt.IsZero() && !at.Before(m.retryAt) {
			if err := m.askHistory(at); err != nil {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		err = m.take((*buffer)[:n], at)
		c.buffers.Put(buffer)
		if err != nil {
			return err
		}
	}
}

// read waits without a buffer and takes one only when there is something to read.
func (m *member) read(raw syscall.RawConn) (*[]byte, int, error) {
	var buffer *[]byte
	var n int
	var failed error
	err := raw.Read(func(fd uintptr) bool {
		buffer = m.crowd.buffers.Get().(*[]byte)
		// Nobody else reads the pooled buffer, so a frame left unfinished goes first.
		kept := copy(*buffer, m.partial)
		for {
			n, failed = syscall.Read(int(fd), (*buffer)[kept:])
			if failed != syscall.EINTR {
				break
			}
		}
		if failed == syscall.EAGAIN {
			m.crowd.buffers.Put(buffer)
			failed = nil
			return false
		}
		if failed == nil && n == 0 {
			failed = io.EOF
		}
		m.crowd.bytes.Add(int64(max(0, n)))
		n = max(0, n) + kept
		return true
	})
	if err == nil {
		err = failed
	}
	return buffer, n, err
}

// take handles the whole frames in data and keeps the rest.
func (m *member) take(data []byte, at time.Time) error {
	for {
		size, header, opcode := frame(data)
		if size < 0 || len(data) < header+size {
			break
		}
		if header+size > 64<<10 {
			return fmt.Errorf("frame of %d bytes", size)
		}
		m.crowd.frames.Add(1)
		if opcode == 8 {
			return fmt.Errorf("closed by the gateway: %q", data[header:header+size])
		}
		for line := range bytes.SplitSeq(data[header:header+size], []byte("\n")) {
			if err := m.handle(line, at); err != nil {
				return err
			}
		}
		data = data[header+size:]
	}
	m.partial = append(m.partial[:0], data...)
	if len(m.partial) == 0 {
		m.partial = nil
	}
	return nil
}

// frame reads a header: the payload's size, or -1 if data ends first, and its own.
func frame(data []byte) (size, header int, opcode byte) {
	if len(data) < 2 {
		return -1, 0, 0
	}
	opcode, size = data[0]&15, int(data[1]&127)
	switch {
	case size == 126 && len(data) >= 4:
		return int(binary.BigEndian.Uint16(data[2:])), 4, opcode
	case size == 127 && len(data) >= 10:
		return int(binary.BigEndian.Uint64(data[2:])), 10, opcode
	case size >= 126:
		return -1, 0, 0
	}
	return size, 2, opcode
}

func (m *member) handle(line []byte, at time.Time) error {
	c := m.crowd
	if data, ok := bytes.CutPrefix(line, c.pushPrefix); ok {
		b := c.parse(data)
		sum := uint64(crc32.ChecksumIEEE(data))
		m.mu.Lock()
		m.delivered += b.messages
		m.dropped += b.dropped
		m.digest = m.digest*1099511628211 + sum
		m.mu.Unlock()
		now := at.UnixNano() + c.offset.Load()
		for _, sent := range b.sent {
			c.latency.add(m.number, time.Duration(now-sent))
			m.newest = max(m.newest, sent)
		}
		return nil
	}
	if len(line) == 0 {
		return nil
	}
	if string(line) == "{}" { // A ping.
		return m.send(struct{}{})
	}
	if !bytes.HasPrefix(line, []byte(`{"id":`)) {
		return nil // Another channel's push, or none of ours.
	}
	digits, _, _ := bytes.Cut(line[len(`{"id":`):], []byte(","))
	id, _ := strconv.Atoi(string(bytes.TrimSuffix(digits, []byte("}"))))
	failed := bytes.Contains(line[:min(len(line), 40)], []byte(`"error":`))
	switch {
	case failed && (id == connectID || id == subscribeID):
		return fmt.Errorf("refused: %s", line)
	case id == connectID:
		return m.send(map[string]any{"id": subscribeID, "subscribe": map[string]any{"channel": c.options.Channel}})
	case id == subscribeID:
		return m.askHistory(at)
	case failed:
		// As the web client does.
		c.historyFailed.Add(1)
		c.failed(fmt.Errorf("history: %s", line))
		m.retryAt = at.Add(backoff(0, c.options.MinDelay, c.options.MaxDelay))
		return nil
	}
	m.joined = true
	c.open.Add(1)
	c.history.add(m.number, at.Sub(m.asked))
	if !m.lostAt.IsZero() {
		c.back.add(m.number, at.Sub(m.lostAt))
		if oldest := firstSent(line); oldest > 0 && m.lastSeen > 0 {
			c.gap.add(m.number, time.Duration(max(0, oldest-m.lastSeen)))
		}
	}
	m.retryAt = time.Time{}
	return nil
}

// firstSent is the time in the first message of a history, which lists the oldest first, or 0.
func firstSent(history []byte) int64 {
	_, text, _ := bytes.Cut(history, []byte(`"text":"`))
	digits, _, _ := bytes.Cut(text, []byte(`"`))
	sent, _ := strconv.ParseInt(string(digits), 10, 64)
	return sent
}

func (m *member) askHistory(at time.Time) error {
	m.asked, m.retryAt = at, time.Time{}
	m.requestID++
	return m.send(map[string]any{"id": m.requestID, "rpc": map[string]any{
		"method": "chat:history", "data": map[string]any{"channel": m.crowd.options.Channel},
	}})
}

// send writes one text frame. The mask is zero, which leaves the text as it is.
func (m *member) send(command any) error {
	text, err := json.Marshal(command)
	if err != nil {
		return err
	}
	out := []byte{0x81}
	if len(text) < 126 {
		out = append(out, 0x80|byte(len(text)))
	} else {
		out = binary.BigEndian.AppendUint16(append(out, 0x80|126), uint16(len(text)))
	}
	out = append(append(out, 0, 0, 0, 0), text...)
	_ = m.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
	_, err = m.conn.Write(out)
	return err
}

func handshake(conn net.Conn, host string) error {
	if _, err := fmt.Fprintf(conn, "GET /connection/websocket HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"+
		"Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n", host); err != nil {
		return err
	}
	// The gateway says nothing more until it is asked, so this reads the reply and no further.
	var reply []byte
	buffer := make([]byte, 512)
	for !bytes.HasSuffix(reply, []byte("\r\n\r\n")) {
		n, err := conn.Read(buffer)
		reply = append(reply, buffer[:n]...)
		if err != nil {
			return fmt.Errorf("handshake: %w", err)
		}
		if len(reply) > 8<<10 {
			return errors.New("handshake: reply too long")
		}
	}
	if !bytes.HasPrefix(reply, []byte("HTTP/1.1 101 ")) {
		return fmt.Errorf("handshake: %q", reply[:min(len(reply), 200)])
	}
	return nil
}

// Histogram counts durations by the millisecond, so that reports from several machines add up.
type Histogram map[int]int64

// Add merges another histogram.
func (h *Histogram) Add(o Histogram) {
	if *h == nil {
		*h = Histogram{}
	}
	for ms, n := range o {
		(*h)[ms] += n
	}
}

// Count is how many durations it holds.
func (h Histogram) Count() (n int64) {
	for v := range maps.Values(h) {
		n += v
	}
	return n
}

// At is the duration that the share p of all did not exceed, rounded up to a millisecond.
func (h Histogram) At(p float64) time.Duration {
	left := max(1, int64(p*float64(h.Count())+0.5))
	for ms := range longestMS + 1 {
		if left -= h[ms]; left <= 0 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	return 0
}

// longestMS also counts everything that took longer.
const longestMS = 60_000

// recorder is a histogram that many connections write to at once, in stripes so that they
// seldom touch the same counter.
type recorder struct {
	stripes [16]atomic.Pointer[[longestMS + 1]atomic.Int64]
}

func (r *recorder) add(number int, d time.Duration) {
	stripe := &r.stripes[number%len(r.stripes)]
	counts := stripe.Load()
	if counts == nil {
		stripe.CompareAndSwap(nil, new([longestMS + 1]atomic.Int64))
		counts = stripe.Load()
	}
	ms := (d + time.Millisecond - 1) / time.Millisecond
	counts[min(max(ms, 0), longestMS)].Add(1)
}

func (r *recorder) reset() {
	for i := range r.stripes {
		r.stripes[i].Store(nil)
	}
}

func (r *recorder) read() Histogram {
	h := Histogram{}
	for i := range r.stripes {
		if counts := r.stripes[i].Load(); counts != nil {
			for ms := range counts {
				if n := counts[ms].Load(); n > 0 {
					h[ms] += n
				}
			}
		}
	}
	return h
}

// CPU is the processor time this process has used.
func CPU() time.Duration {
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
		return 0
	}
	return time.Duration(usage.Utime.Nano() + usage.Stime.Nano())
}
