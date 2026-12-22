package directory

import (
	"sync"
	"time"
)

// Heartbeats need no sign-in, so what one address and everyone together can add
// is capped. The cap per address leaves room for a household or an office behind
// one address. Behind a reverse proxy without TRUST_PROXY every viewer has the
// proxy's address, and counts stop at this.
const (
	maxViewersPerAddr = 200
	maxViewers        = 200_000
)

type viewerKey struct{ addr, id string }

type heartbeat struct {
	broadcast string
	seen      time.Time
	// counted says this viewer's arrival at broadcast is in arrivals.
	counted bool
}

// viewers remembers who sent a heartbeat in the last ttl.
type viewers struct {
	ttl time.Duration

	mu      sync.Mutex
	beats   map[viewerKey]heartbeat
	perAddr map[string]int
	swept   time.Time
	// Viewers by where they came from, until TakeArrivals.
	arrivals map[Arrival]int
}

func newViewers(ttl time.Duration) *viewers {
	return &viewers{ttl: ttl, beats: map[viewerKey]heartbeat{}, perAddr: map[string]int{}, arrivals: map[Arrival]int{}}
}

func (v *viewers) beat(addr, id, broadcast string, now time.Time) {
	v.mu.Lock()
	defer v.mu.Unlock()
	// Frees memory even while nobody asks for counts.
	if now.Sub(v.swept) >= v.ttl {
		v.sweep(now)
	}
	key := viewerKey{addr, id}
	old, known := v.beats[key]
	if !known {
		if v.perAddr[addr] >= maxViewersPerAddr || len(v.beats) >= maxViewers {
			return
		}
		v.perAddr[addr]++
	}
	v.beats[key] = heartbeat{broadcast, now, old.counted && old.broadcast == broadcast}
}

// arrive adds the viewer to arrivals unless they are there already, and reports
// whether they are counted. A viewer whose heartbeat the caps refused is not.
func (v *viewers) arrive(key viewerKey, a Arrival) bool {
	v.mu.Lock()
	defer v.mu.Unlock()
	beat, known := v.beats[key]
	if !known || beat.broadcast != a.Broadcast {
		return false
	}
	if !beat.counted {
		if _, ok := v.arrivals[a]; !ok && len(v.arrivals) >= maxArrivals {
			return false
		}
		v.arrivals[a]++
		beat.counted = true
		v.beats[key] = beat
	}
	return true
}

// counts returns the viewers of each broadcast.
func (v *viewers) counts(now time.Time) map[string]int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.sweep(now)
}

// sweep forgets viewers who stopped reporting and counts the rest.
func (v *viewers) sweep(now time.Time) map[string]int {
	counts := map[string]int{}
	for key, beat := range v.beats {
		if now.Sub(beat.seen) <= v.ttl {
			counts[beat.broadcast]++
			continue
		}
		delete(v.beats, key)
		if v.perAddr[key.addr]--; v.perAddr[key.addr] == 0 {
			delete(v.perAddr, key.addr)
		}
	}
	v.swept = now
	return counts
}
