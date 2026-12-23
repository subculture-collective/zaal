package chat

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"
)

// Callers share a read, but never one that began before they asked.
func TestSharedReads(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var s shared[int64]
		var state, reads atomic.Int64
		read := func() (int64, error) {
			reads.Add(1)
			seen := state.Load()
			time.Sleep(time.Second)
			return seen, nil
		}
		var callers sync.WaitGroup
		ask := func(want int64) {
			callers.Go(func() {
				if got, err := s.get(t.Context(), "a", read); err != nil || got != want {
					t.Errorf("got %d, %v; want %d", got, err, want)
				}
			})
		}
		ask(0)
		synctest.Wait()
		// The read under way has already seen 0.
		state.Store(1)
		for range 1000 {
			ask(1)
		}
		synctest.Wait()
		callers.Wait()
		if reads.Load() != 2 {
			t.Errorf("%d reads for 1001 callers, want 2", reads.Load())
		}
		synctest.Wait()
		if len(s.reads) != 0 {
			t.Error("a read is still listed after it ended")
		}

		// Another channel does not wait, and one caller giving up does not end the others' read.
		ctx, cancel := context.WithCancel(t.Context())
		callers.Go(func() {
			if _, err := s.get(ctx, "a", read); !errors.Is(err, context.Canceled) {
				t.Errorf("a caller that gave up got %v", err)
			}
		})
		synctest.Wait()
		cancel()
		ask(1)
		started := time.Now()
		if _, err := s.get(t.Context(), "b", read); err != nil || time.Since(started) != time.Second {
			t.Errorf("another channel took %v, %v", time.Since(started), err)
		}
		callers.Wait()
	})
}
