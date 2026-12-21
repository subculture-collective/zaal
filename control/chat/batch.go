package chat

import (
	"encoding/json"
	"fmt"
	"log"
	"math/rand/v2"
	"slices"
	"sync"
	"time"
)

const (
	// Clients get a channel's messages in batches, this often while there are any.
	MinBatchInterval     = 100 * time.Millisecond
	MaxBatchInterval     = 250 * time.Millisecond
	DefaultBatchInterval = 150 * time.Millisecond
	// DefaultBatchRate is how many messages a second a channel delivers live
	// before clients get a sample.
	DefaultBatchRate = 30
)

// Batch is the messages a channel's clients get at once.
type Batch struct {
	// Type is "batch".
	Type    string `json:"type"`
	Channel string `json:"channel"`
	// Messages are oldest first.
	Messages []Message `json:"messages"`
	// Dropped counts the messages left out of this batch because the channel is
	// over its rate. They are in history.
	Dropped int `json:"dropped"`
}

// batcher collects each channel's accepted messages and releases them in
// batches, each message once its ReleaseAtMS has come. A channel delivers rate messages a second, and up to a second's
// worth at once after a quiet spell; beyond that it delivers a random sample.
// It counts per chat service instance.
type batcher struct {
	rate float64

	mu       sync.Mutex
	channels map[string]*queue // by stream
}

type queue struct {
	waiting []Message
	// allowance is how many messages the channel may deliver as of refilled.
	allowance float64
	refilled  time.Time
}

func newBatcher(rate int) *batcher {
	return &batcher{rate: float64(rate), channels: map[string]*queue{}}
}

func (b *batcher) add(stream string, msg Message, now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	q, ok := b.channels[stream]
	if !ok {
		q = &queue{allowance: b.rate, refilled: now}
		b.channels[stream] = q
	}
	q.waiting = append(q.waiting, msg)
}

// remove takes a deleted message out of the next batch.
func (b *batcher) remove(stream, id string) {
	b.removeIf(stream, func(m Message) bool { return m.ID == id })
}

// removeUser takes a user's messages received up to atMS (Unix milliseconds)
// out of the next batch, and returns them.
func (b *batcher) removeUser(stream, userID string, atMS int64) []Message {
	return b.removeIf(stream, func(m Message) bool {
		return m.UserID == userID && m.ReceivedAtMS <= atMS
	})
}

// removeUntil takes every message received up to atMS (Unix milliseconds) out
// of the next batch, and returns them.
func (b *batcher) removeUntil(stream string, atMS int64) []Message {
	return b.removeIf(stream, func(m Message) bool { return m.ReceivedAtMS <= atMS })
}

// removeIf also empties the quotes that replies still waiting have of the
// messages it takes out, as the chat delay holds those back long enough for a
// moderator to remove what they quote.
func (b *batcher) removeIf(stream string, match func(Message) bool) []Message {
	b.mu.Lock()
	defer b.mu.Unlock()
	q, ok := b.channels[stream]
	if !ok {
		return nil
	}
	var removed []Message
	gone := map[string]bool{}
	q.waiting = slices.DeleteFunc(q.waiting, func(m Message) bool {
		if !match(m) {
			return false
		}
		removed, gone[m.ID] = append(removed, m), true
		return true
	})
	for i, m := range q.waiting {
		if m.Reply != nil && gone[m.Reply.ID] {
			quote := *m.Reply
			quote.Text = ""
			q.waiting[i].Reply = &quote
		}
	}
	return removed
}

// flush hands each channel's batch to publish.
func (b *batcher) flush(now time.Time, publish func(stream string, batch Batch)) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for stream, q := range b.channels {
		q.allowance = min(b.rate, q.allowance+b.rate*now.Sub(q.refilled).Seconds())
		q.refilled = now
		var due, later []Message
		for _, m := range q.waiting {
			if m.waiting(now) {
				later = append(later, m)
			} else {
				due = append(due, m)
			}
		}
		q.waiting = later
		if len(due) == 0 {
			// With a full allowance again, it is no different from a new queue.
			if len(later) == 0 && q.allowance == b.rate {
				delete(b.channels, stream)
			}
			continue
		}
		kept := sample(due, int(q.allowance))
		q.allowance -= float64(len(kept))
		publish(stream, Batch{
			Type:     "batch",
			Channel:  channelPrefix + stream,
			Messages: kept,
			Dropped:  len(due) - len(kept),
		})
	}
}

// sample returns n of the messages, picked at random, in their order; or all of
// them if there are no more than n.
func sample(messages []Message, n int) []Message {
	if len(messages) <= n {
		return messages
	}
	picked := rand.Perm(len(messages))[:n]
	slices.Sort(picked)
	kept := make([]Message, n)
	for i, at := range picked {
		kept[i] = messages[at]
	}
	return kept
}

// deliver publishes the batches every interval until Close.
func (s *Service) deliver(interval time.Duration) {
	defer close(s.delivered)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	flush := func(now time.Time) {
		s.batches.flush(now, func(stream string, batch Batch) {
			data, err := json.Marshal(batch)
			if err == nil {
				err = s.nc.Publish(liveSubject+stream, data)
			}
			if err != nil {
				log.Print(fmt.Errorf("publish %d messages to %s: %w", len(batch.Messages), batch.Channel, err))
			}
		})
	}
	for {
		select {
		case now := <-ticker.C:
			flush(now)
		case <-s.closing:
			flush(time.Now())
			return
		}
	}
}

// Close publishes the messages still waiting for a batch, but not those the
// chat delay still holds back: history has them once their time comes. Call it
// once, when no more calls are being served.
func (s *Service) Close() {
	close(s.closing)
	<-s.delivered
}
