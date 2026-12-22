// Package events publishes channel changes to Centrifugo's raw NATS broker.
package events

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
)

type Event struct {
	ID    string `json:"id"`
	At    int64  `json:"at"` // Unix microseconds
	Type  string `json:"type"`
	Value string `json:"value,omitempty"`
	// Amount is the number that alert variants and messages use when Value does not carry it,
	// such as what a redemption cost.
	Amount string `json:"amount,omitempty"`
	// Test marks an event the streamer sent to try their alerts. Alert sources
	// show it; the history, the desk's feed and automation ignore it.
	Test bool `json:"test,omitempty"`
}

type Publish func(owner, kind, value string)

// testPrefix marks a test event's type on its way through Publish, so that
// wrappers around it carry the mark without a second publisher and clock.
const testPrefix = "test."

// amountMark carries an event's number through Publish, as testPrefix does its mark.
const amountMark = "#"

// Amount publishes an event with its number.
func (publish Publish) Amount(owner, kind, value string, amount int) {
	publish(owner, kind+amountMark+strconv.Itoa(amount), value)
}

// Test publishes a test event.
func (publish Publish) Test(owner, kind, value string) {
	publish(owner, testPrefix+kind, value)
}

// DeckFeed receives only invalidations. A triage grant must never expose
// the owner's activity stream.
func DeckFeed(owner string) string { return "deck-" + owner }

func (publish Publish) DeckChanged(owner string) {
	if publish != nil {
		publish(owner, "deck.changed", "")
		publish(DeckFeed(owner), "deck.changed", "")
	}
}

// New publishes to nc. Each record, such as Record, is given every event but the
// tests after it has gone out live, whether or not that succeeded.
func New(nc *nats.Conn, record ...func(owner string, e Event)) Publish {
	var mu sync.Mutex
	var last int64
	send := func(owner, kind, value string) Event {
		mu.Lock()
		defer mu.Unlock()
		last = max(last+1, time.Now().UnixMicro())
		var id [16]byte
		rand.Read(id[:])
		kind, test := strings.CutPrefix(kind, testPrefix)
		kind, amount, _ := strings.Cut(kind, amountMark)
		e := Event{ID: hex.EncodeToString(id[:]), At: last, Type: kind, Value: value, Amount: amount, Test: test}
		data, _ := json.Marshal(e)
		if err := nc.Publish("events."+owner, data); err != nil {
			log.Print("channel event publication failed")
		}
		return e
	}
	return func(owner, kind, value string) {
		e := send(owner, kind, value)
		if e.Test {
			return
		}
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
