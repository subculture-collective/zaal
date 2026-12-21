// Package events publishes channel changes to Centrifugo's raw NATS broker.
package events

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
)

type Event struct {
	ID    string `json:"id"`
	At    int64  `json:"at"` // Unix microseconds
	Type  string `json:"type"`
	Value string `json:"value,omitempty"`
}

type Publish func(owner, kind, value string)

// DeckFeed receives only invalidations. A triage grant must never expose
// the owner's activity stream.
func DeckFeed(owner string) string { return "deck-" + owner }

func (publish Publish) DeckChanged(owner string) {
	if publish != nil {
		publish(owner, "deck.changed", "")
		publish(DeckFeed(owner), "deck.changed", "")
	}
}

// New publishes to nc. Each record, such as Record, is given every event after
// it has gone out live, whether or not that succeeded.
func New(nc *nats.Conn, record ...func(owner string, e Event)) Publish {
	var mu sync.Mutex
	var last int64
	send := func(owner, kind, value string) Event {
		mu.Lock()
		defer mu.Unlock()
		last = max(last+1, time.Now().UnixMicro())
		var id [16]byte
		rand.Read(id[:])
		e := Event{hex.EncodeToString(id[:]), last, kind, value}
		data, _ := json.Marshal(e)
		if err := nc.Publish("events."+owner, data); err != nil {
			log.Print("channel event publication failed")
		}
		return e
	}
	return func(owner, kind, value string) {
		e := send(owner, kind, value)
		for _, r := range record {
			r(owner, e)
		}
	}
}

// Raid is the JSON value shared by raid.in and raid.out.
type Raid struct {
	From    string `json:"from"`
	To      string `json:"to"`
	Viewers int    `json:"viewers"`
}
