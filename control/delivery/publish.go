package delivery

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/subculture-collective/zaal/control/internal/response"
)

// publishedFor is how long a report of forwardd's counts. It reports about twice a
// second, so a forwardd that stops is noticed before its viewers' next request.
const publishedFor = 3 * time.Second

// SyncRequest is what forwardd says is on offer at each relay, by relay ID.
type SyncRequest struct {
	Published map[string][]string `json:"published"`
}

// SyncReply lists the live broadcasts that may be published to other vendors.
// Everything else must not be, and forwardd stops what is no longer listed.
type SyncReply struct {
	Broadcasts []string `json:"broadcasts"`
}

// Vendors reports whether the configuration has a relay of another vendor.
func (b *Broker) Vendors() bool {
	return slices.ContainsFunc(b.relays, func(r *relay) bool { return r.Vendor != Own })
}

// Sync serves forwardd (control/forward) on the internal API: it takes what is
// published and answers with what may be. live lists the channels on air now.
func (b *Broker) Sync(live func(context.Context) ([]string, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req SyncRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
			_ = response.WriteJSON(w, http.StatusBadRequest, map[string]string{"error": "bad request"})
			return
		}
		for _, relay := range b.relays {
			if relay.Vendor != Own {
				relay.published.set(req.Published[relay.ID])
			}
		}
		broadcasts, err := live(r.Context())
		if err != nil {
			log.Printf("delivery: cannot list the live streams, so none may be published to other vendors: %v", err)
			_ = response.WriteJSON(w, http.StatusBadGateway, map[string]string{"error": "cannot list the live streams"})
			return
		}
		reply := SyncReply{Broadcasts: []string{}}
		for _, broadcast := range broadcasts {
			if !b.Privacy.OwnOnly(r.Context(), broadcast) {
				reply.Broadcasts = append(reply.Broadcasts, broadcast)
			}
		}
		_ = response.WriteJSON(w, http.StatusOK, reply)
	}
}

// lease is a list of broadcasts that runs out unless it is set again.
type lease struct {
	mu         sync.RWMutex
	broadcasts []string
	until      time.Time
}

func (l *lease) set(broadcasts []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.broadcasts, l.until = broadcasts, time.Now().Add(publishedFor)
}

func (l *lease) has(broadcast string) bool {
	l.mu.RLock()
	defer l.mu.RUnlock()
	return time.Now().Before(l.until) && slices.Contains(l.broadcasts, broadcast)
}
