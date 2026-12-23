package hlsedge

import (
	"container/list"
	"context"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

// answer is the origin's answer to one request.
type answer struct {
	kind        kind
	status      int
	contentType string
	body        []byte
	fetched     time.Time
	// How old it was when it arrived, if the origin is a cache.
	age time.Duration
}

// What an entry takes besides its file, roughly, so that many small answers
// count too.
const entryBytes = 1 << 10

type entry struct {
	name string
	// Closed when file is set.
	done chan struct{}
	file *answer
	// Its place in the order of use, once done.
	place *list.Element
}

func (e *entry) bytes() int64 { return entryBytes + int64(len(e.file.body)) }

// cache holds files by name, and the requests for those on their way.
type cache struct {
	limit int64
	now   func() time.Time

	mu      sync.Mutex
	entries map[string]*entry
	// Entries that are done, the last used first.
	used  *list.List
	bytes int64
}

func newCache(limit int64, now func() time.Time) *cache {
	return &cache{limit: limit, now: now, entries: map[string]*entry{}, used: list.New()}
}

func (c *cache) size() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.bytes
}

// get returns the file of that name and where it came from. When there is no
// fresh copy the first caller has it fetched, and every caller until it arrives
// waits for that one. It returns nil when ctx ends first.
func (c *cache) get(ctx context.Context, name string, waiting prometheus.Gauge, fetch func() *answer) (*answer, string) {
	c.mu.Lock()
	result := "coalesced"
	e := c.entries[name]
	if e != nil && e.file != nil {
		if c.fresh(e) {
			c.used.MoveToFront(e.place)
			c.mu.Unlock()
			return e.file, "hit"
		}
		c.drop(e)
		e = nil
	}
	if e == nil {
		result = "miss"
		e = &entry{name: name, done: make(chan struct{})}
		c.entries[name] = e
		go func() {
			file := fetch()
			c.mu.Lock()
			e.file = file
			c.keep(e)
			c.mu.Unlock()
			close(e.done)
		}()
	}
	c.mu.Unlock()
	waiting.Inc()
	defer waiting.Dec()
	select {
	case <-e.done:
		return e.file, result
	case <-ctx.Done():
		return nil, ""
	}
}

func (c *cache) fresh(e *entry) bool {
	return c.now().Sub(e.file.fetched) < e.file.kind.keep
}

// keep adds an entry whose file has arrived, and makes room for it. The caller
// holds c.mu.
func (c *cache) keep(e *entry) {
	e.place = c.used.PushFront(e)
	c.bytes += e.bytes()
	for last := c.used.Back(); last != e.place; last = c.used.Back() {
		old := last.Value.(*entry)
		if c.bytes <= c.limit && c.fresh(old) {
			return
		}
		c.drop(old)
	}
}

// drop forgets an entry that is done. The caller holds c.mu.
func (c *cache) drop(e *entry) {
	c.used.Remove(e.place)
	delete(c.entries, e.name)
	c.bytes -= e.bytes()
}
