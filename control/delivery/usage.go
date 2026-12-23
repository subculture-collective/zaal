package delivery

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	usageEvery   = 2 * time.Second
	usageTimeout = 3 * time.Second
	// usageFailures readings in a row that fail make a relay's usage unknown.
	usageFailures = 3
	// viewerMbps is what a viewer who was just sent to a relay is taken to need: a
	// 3 Mbit/s stream is 3.6 on the wire.
	viewerMbps = 4
	// reopenAt is the load at which a full relay gets new viewers again. Between
	// this and 1 it stays as it was, so it does not open for every viewer who leaves.
	reopenAt = 0.9
	// A viewer who was told that every relay is full asks again after a random time
	// from retryMoQ to twice that.
	retryMoQ = 2 * time.Minute
)

// Capacity is what a relay carries before new viewers go elsewhere. It is full
// at whichever limit it reaches first; 0 is no limit.
type Capacity struct {
	// Mbps is what the relay sends to everyone, in Mbit/s.
	Mbps int `json:"mbps"`
	// Sessions counts every connection: viewers, publishers and other relays.
	Sessions int `json:"sessions"`
}

// usage is how much of a relay's capacity is in use: what the relay last said of
// itself, and the viewers sent there whom that cannot show yet.
type usage struct {
	relay    string
	capacity Capacity

	mu       sync.Mutex
	known    bool
	full     bool
	failures int // in a row
	sessions float64
	mbps     float64
	// The last two readings, the latest first. The rate is taken over both
	// intervals, which evens out the bursts of a stream's keyframes.
	last [2]reading
	// Viewers sent here since the last reading, between it and the one before, and
	// in the interval before that.
	handed [3]float64
}

// reading is what a relay says of itself at one moment.
type reading struct {
	at       time.Time
	sessions float64
	bytes    float64 // sent since the relay started
}

func newUsage(r Relay) *usage {
	u := &usage{relay: r.ID, capacity: *r.Capacity}
	relayFull.WithLabelValues(r.ID).Set(0)
	return u
}

// isFull reports whether new viewers should go elsewhere. A relay without a
// capacity never is.
func (u *usage) isFull() bool {
	if u == nil {
		return false
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	return u.full
}

// connected is how many sessions the relay last said it has, 0 when that is unknown.
func (u *usage) connected() int {
	if u == nil {
		return 0
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	return int(u.sessions)
}

// hand counts a viewer who was just sent to the relay.
func (u *usage) hand() {
	if u == nil {
		return
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	u.handed[0]++
	u.update()
}

// observe takes the result of one reading.
//
// A relay that cannot be read keeps its last reading for a moment, with the
// viewers sent there since on top. After that it counts as having room: it gets
// viewers as if it had no capacity, and its health check still takes it out when
// it stops serving. The other way round, one broken metric would send every
// viewer to LL-HLS.
func (u *usage) observe(now reading, err error) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if err != nil {
		if u.failures++; u.failures != usageFailures {
			return
		}
		log.Printf("delivery: cannot read how busy relay %s is, so it counts as having room: %v", u.relay, err)
		u.known, u.full, u.sessions, u.last = false, false, 0, [2]reading{}
		relayFull.WithLabelValues(u.relay).Set(0)
		relayLoad.DeleteLabelValues(u.relay)
		return
	}
	if !u.known {
		// Whoever was sent there meanwhile is in this reading.
		u.handed = [3]float64{}
		log.Printf("delivery: relay %s has %.0f sessions", u.relay, now.sessions)
		if now.sessions == 0 {
			log.Printf("delivery: relay %s is empty, or its [stats] are off and it can never be full", u.relay)
		}
	}
	u.known, u.failures = true, 0
	if now.bytes < u.last[0].bytes {
		u.last = [2]reading{} // the relay restarted
	}
	since := u.last[1]
	if since.at.IsZero() {
		since = u.last[0]
	}
	u.mbps = 0
	if elapsed := now.at.Sub(since.at).Seconds(); !since.at.IsZero() && elapsed > 0 {
		u.mbps = (now.bytes - since.bytes) * 8 / 1e6 / elapsed
	}
	u.sessions = now.sessions
	u.last = [2]reading{now, u.last[0]}
	u.handed = [3]float64{0, u.handed[0], u.handed[1]}
	u.update()
}

// update works out the load. u.mu is held.
func (u *usage) update() {
	if !u.known {
		return
	}
	// A viewer sent here just before a reading may not have connected by then, and
	// one who has is in only part of the time the rate is taken over.
	recent := u.handed[0] + u.handed[1]
	load := 0.0
	if u.capacity.Sessions > 0 {
		load = (u.sessions + recent) / float64(u.capacity.Sessions)
	}
	if u.capacity.Mbps > 0 {
		load = max(load, (u.mbps+viewerMbps*(recent+u.handed[2]))/float64(u.capacity.Mbps))
	}
	relayLoad.WithLabelValues(u.relay).Set(load)
	switch {
	case !u.full && load >= 1:
		u.full = true
		relayFull.WithLabelValues(u.relay).Set(1)
		log.Printf("delivery: relay %s is full and gets no new viewers while another has room: %.0f sessions, %.0f Mbit/s, %.0f viewers just sent there", u.relay, u.sessions, u.mbps, recent)
	case u.full && load <= reopenAt:
		u.full = false
		relayFull.WithLabelValues(u.relay).Set(0)
		log.Printf("delivery: relay %s has room again: %.0f sessions, %.0f Mbit/s", u.relay, u.sessions, u.mbps)
	}
}

// runUsage reads r's usage until ctx ends.
func (b *Broker) runUsage(ctx context.Context, r *relay) {
	ticker := time.NewTicker(usageEvery)
	defer ticker.Stop()
	for {
		now, err := b.readUsage(ctx, r.UsageURL)
		if ctx.Err() != nil {
			return
		}
		r.usage.observe(now, err)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (b *Broker) readUsage(ctx context.Context, address string) (reading, error) {
	ctx, cancel := context.WithTimeout(ctx, usageTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return reading{}, errors.New("bad usage_url")
	}
	// Only a relay on another machine asks who wants to know, over https.
	if b.UsageToken != nil && req.URL.Scheme == "https" {
		req.Header.Set("Authorization", "Bearer "+b.UsageToken(req.URL.Hostname()))
	}
	res, err := b.UsageClient.Do(req)
	if err != nil {
		return reading{}, withoutURL(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return reading{}, fmt.Errorf("status %d", res.StatusCode)
	}
	now := reading{at: time.Now()}
	err = usageLines(res.Body, func(name, line string) error {
		value, err := strconv.ParseFloat(line[strings.LastIndexByte(line, ' ')+1:], 64)
		if name == sessionsSeries {
			now.sessions += value
		} else {
			now.bytes += value
		}
		return err
	})
	return now, err
}

// The relay's own metrics that say how busy it is, with its [stats] on. Both have
// a series for each kind of session, and none before the first session.
const (
	sessionsSeries = "moq_relay_sessions_connected"
	bytesSeries    = "moq_relay_wire_tx_bytes_total"
	metricsEnd     = "# EOF"
)

// usageLines calls f with each line of a relay's metrics that says how busy it is.
func usageLines(metrics io.Reader, f func(name, line string) error) error {
	ended := false
	lines := bufio.NewScanner(metrics)
	for lines.Scan() {
		line := lines.Text()
		ended = ended || line == metricsEnd
		name := line
		if i := strings.IndexAny(line, "{ "); i >= 0 {
			name = line[:i]
		}
		if name != sessionsSeries && name != bytesSeries {
			continue
		}
		if err := f(name, line); err != nil {
			return err
		}
	}
	if err := lines.Err(); err != nil {
		return err
	}
	// Some other page, or half of one, would look like an empty relay.
	if !ended {
		return errors.New("not the whole of a relay's metrics")
	}
	return nil
}

// CopyUsage writes the part of a relay's metrics that says how busy it is, and
// nothing else of them: what a relay on another machine tells the broker.
func CopyUsage(w io.Writer, metrics io.Reader) error {
	err := usageLines(metrics, func(_, line string) error {
		_, err := fmt.Fprintln(w, line)
		return err
	})
	if err == nil {
		_, err = fmt.Fprintln(w, metricsEnd)
	}
	return err
}

// checkCapacity refuses half a setting, which would never make the relay full.
func (r Relay) checkCapacity() error {
	if r.Capacity == nil && r.UsageURL == "" {
		return nil
	}
	c := r.Capacity
	switch {
	case r.Vendor != Own:
		return errors.New("capacity and usage_url are for our own relays")
	case c == nil || !isURL(r.UsageURL):
		return errors.New("capacity needs a usage_url with an http or https URL, and the reverse")
	case c.Mbps < 0 || c.Sessions < 0 || c.Mbps == 0 && c.Sessions == 0:
		return errors.New("capacity needs mbps, sessions or both, above 0")
	}
	return nil
}
