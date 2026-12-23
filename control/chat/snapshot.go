package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"time"
)

// snapshot is the part of a channel's history that is the same for every caller. When a gateway
// goes away its viewers all ask for history within seconds, and one snapshot costs two JetStream
// consumers and several reads of the state bucket, so callers share it. See shared.
type snapshot struct {
	logged  []Message
	removed []Event
	// clearedAt is when a moderator last cleared chat, in Unix milliseconds.
	clearedAt int64
	// room holds the channel's rules, and nothing of the caller's.
	room Room
}

// snapshotTimeout bounds one read, which no single caller's own deadline may cut short. The
// gateways give up on a call after three seconds.
const snapshotTimeout = 3 * time.Second

// snapshot reads the channel's history and rules, or joins a read that has yet to start.
func (s *Service) snapshot(ctx context.Context, stream string) (*snapshot, error) {
	return s.snapshots.get(ctx, stream, func() (*snapshot, error) {
		ctx, cancel := context.WithTimeout(context.Background(), snapshotTimeout)
		defer cancel()
		return s.readSnapshot(ctx, stream)
	})
}

func (s *Service) readSnapshot(ctx context.Context, stream string) (*snapshot, error) {
	logged, err := read(ctx, s.history, logSubject+stream)
	if err != nil {
		return nil, err
	}
	// Read after the messages, so that a deletion made in between is applied.
	removed, err := read(ctx, s.deletions, deletedSubject+stream)
	if err != nil {
		return nil, err
	}
	snap := &snapshot{logged: make([]Message, len(logged)), removed: make([]Event, len(removed))}
	for i, raw := range logged {
		if err := json.Unmarshal(raw.Data(), &snap.logged[i]); err != nil {
			return nil, fmt.Errorf("decode history of %s: %w", stream, err)
		}
	}
	for i, raw := range removed {
		if err := json.Unmarshal(raw.Data(), &snap.removed[i]); err != nil {
			return nil, fmt.Errorf("decode deletions of %s: %w", stream, err)
		}
	}
	if snap.clearedAt, _, err = s.get(ctx, clearedKey(stream)); err != nil {
		return nil, err
	}
	snap.room, err = s.roomRules(ctx, stream)
	return snap, err
}

// shared lets calls that come at the same time share one read per key. A call never gets a read
// that began before it, because that read may have missed what the caller must see: it waits for
// the one under way to end and shares the next. So nothing is ever stale, and each key has one
// read at a time however many ask.
type shared[T any] struct {
	mu    sync.Mutex
	reads map[string]*sharedRead[T]
}

type sharedRead[T any] struct {
	done  chan struct{}
	value T
	err   error
	// next is wanted once this one ends; nil if nobody asked since it began.
	next *sharedRead[T]
}

// get returns what a read that starts from now on returns.
func (s *shared[T]) get(ctx context.Context, key string, read func() (T, error)) (T, error) {
	s.mu.Lock()
	if s.reads == nil {
		s.reads = map[string]*sharedRead[T]{}
	}
	running := s.reads[key]
	var mine *sharedRead[T]
	switch {
	case running == nil:
		mine = &sharedRead[T]{done: make(chan struct{})}
		s.reads[key] = mine
		go s.run(key, mine, read)
	case running.next == nil:
		running.next = &sharedRead[T]{done: make(chan struct{})}
		mine = running.next
	default:
		mine = running.next
	}
	s.mu.Unlock()
	select {
	case <-mine.done:
		return mine.value, mine.err
	case <-ctx.Done():
		var none T
		return none, ctx.Err()
	}
}

// run reads until nobody waits for another read.
func (s *shared[T]) run(key string, r *sharedRead[T], read func() (T, error)) {
	for r != nil {
		r.value, r.err = read()
		close(r.done)
		s.mu.Lock()
		if r = r.next; r != nil {
			s.reads[key] = r
		} else {
			delete(s.reads, key)
		}
		s.mu.Unlock()
	}
}
