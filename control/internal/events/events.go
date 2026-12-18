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

func New(nc *nats.Conn) Publish {
	var mu sync.Mutex
	var last int64
	return func(owner, kind, value string) {
		mu.Lock()
		defer mu.Unlock()
		last = max(last+1, time.Now().UnixMicro())
		var id [16]byte
		rand.Read(id[:])
		data, _ := json.Marshal(Event{hex.EncodeToString(id[:]), last, kind, value})
		if err := nc.Publish("events."+owner, data); err != nil {
			log.Print("channel event publication failed")
		}
	}
}

// Raid is the JSON value shared by raid.in and raid.out.
type Raid struct {
	From    string `json:"from"`
	To      string `json:"to"`
	Viewers int    `json:"viewers"`
}
