package crowd

import (
	"bytes"
	"hash/maphash"
	"testing"
	"time"
)

func TestHistogram(t *testing.T) {
	var h Histogram
	h.Add(Histogram{1: 98, 5: 1})
	h.Add(Histogram{9: 1})
	for p, want := range map[float64]time.Duration{0: 1, 0.5: 1, 0.98: 1, 0.99: 5, 1: 9} {
		if got := h.At(p); got != want*time.Millisecond {
			t.Errorf("p%v = %v, want %v ms", 100*p, got, int64(want))
		}
	}
	if h.Count() != 100 {
		t.Errorf("count %d, want 100", h.Count())
	}
}

func TestBackoff(t *testing.T) {
	const shortest, longest = 500 * time.Millisecond, 20 * time.Second
	for step, most := range map[int]time.Duration{0: time.Second, 1: 1500 * time.Millisecond, 10: longest, 60: longest} {
		for range 1000 {
			if d := backoff(step, shortest, longest); d < shortest || d > most {
				t.Fatalf("attempt %d waits %v, want %v to %v", step, d, shortest, most)
			}
		}
	}
}

// A publication is counted once per connection, however its bytes arrive.
func TestTakeSplitFrames(t *testing.T) {
	push := `{"push":{"channel":"chat:a","pub":{"data":{"type":"batch","dropped":2,"messages":[{"text":"1000000"},{"text":"not a time"}]}}}}`
	frame := func(text string) []byte {
		if len(text) < 126 {
			return append([]byte{0x81, byte(len(text))}, text...)
		}
		return append([]byte{0x81, 126, byte(len(text) >> 8), byte(len(text))}, text...)
	}
	stream := bytes.Join([][]byte{frame(push), frame(push + "\n" + push), frame(`{"push":{"channel":"other"}}`)}, nil)
	for size := 1; size <= len(stream); size++ {
		c := &Crowd{seed: maphash.MakeSeed(), pushPrefix: []byte(`{"push":{"channel":"chat:a","pub":{"data":`)}
		m := &member{crowd: c}
		for rest := stream; len(rest) > 0; {
			n := min(size, len(rest))
			if err := m.take(append(bytes.Clone(m.partial), rest[:n]...), time.UnixMilli(5)); err != nil {
				t.Fatal(err)
			}
			rest = rest[n:]
		}
		if m.delivered != 6 || m.dropped != 6 || len(m.partial) > 0 || c.frames.Load() != 3 || c.latency.read()[4] != 3 {
			t.Fatalf("%d bytes at a time: %d delivered, %d dropped, %d frames, latency %v", size, m.delivered, m.dropped, c.frames.Load(), c.latency.read())
		}
	}
}

// What a returning viewer's history leaves out is timed from the last message seen before the loss,
// not from one that arrived ahead of the history.
func TestGap(t *testing.T) {
	c := &Crowd{pushPrefix: []byte(`{"push"`)}
	m := &member{crowd: c, lostAt: time.UnixMilli(1), lastSeen: 2e6, newest: 90e6}
	history := `{"id":3,"rpc":{"data":{"messages":[{"id":"a","text":"52000000"},{"id":"b","text":"72000000"}],"deleted":[]}}}`
	if err := m.handle([]byte(history), time.UnixMilli(9)); err != nil {
		t.Fatal(err)
	}
	if gap := c.gap.read(); gap[50] != 1 || c.back.read()[8] != 1 {
		t.Errorf("gap %v, back %v; want 50 and 8 ms", gap, c.back.read())
	}
}
