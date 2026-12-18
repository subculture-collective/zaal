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
