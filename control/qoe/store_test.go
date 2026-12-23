package qoe

import (
	"context"
	"net"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

// testPool starts a throwaway Postgres with the QoE tables.
func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := uint32(l.Addr().(*net.TCPAddr).Port)
	_ = l.Close()
	pg, err := pgtest.Start(port, "")
	if err != nil {
		t.Fatalf("%v (the first run downloads Postgres from Maven Central)", err)
	}
	t.Cleanup(func() { _ = pg.Stop() })

	ctx := context.Background()
	pool, err := pgxpool.New(ctx, pg.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	// Twice: the second run finds nothing to do.
	for range 2 {
		if err := Migrate(ctx, pool); err != nil {
			t.Fatal(err)
		}
	}
	return pool
}

func TestDBStoresAndPrunesEvents(t *testing.T) {
	ctx := context.Background()
	pool := testPool(t)

	ms, fatal := int64(304), false
	target := int64(300)
	db := NewDB(pool)
	err := db.Save(ctx, Batch{
		Session:   "0123456789abcdef0123456789abcdef",
		Broadcast: "alice.hang",
		Events: []Event{
			{T: 1_765_000_000_000, Type: "tier", Tier: "fallback", Reason: "stalls"},
			{T: 1_765_000_000_000, Type: "transport", Tier: "fallback", Transport: "ll-hls", Cause: "stalls"},
			{T: 1_765_000_001_000, Type: "latency", Tier: "fallback", Transport: "ll-hls", Ms: &ms, TargetMs: &target},
			{T: 1_765_000_002_000, Type: "error", Tier: "fallback", Code: "connection", Message: "gone", Fatal: &fatal},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	var (
		events  int
		carried int
		cause   string
		reason  string
		latency int64
		sentAt  time.Time
	)
	err = pool.QueryRow(ctx, `SELECT count(*),
		max(reason) FILTER (WHERE type = 'tier'),
		max(ms) FILTER (WHERE type = 'latency'),
		min(sent_at), count(transport), max(cause)
		FROM qoe_events WHERE broadcast = 'alice.hang'`).Scan(&events, &reason, &latency, &sentAt, &carried, &cause)
	if err != nil {
		t.Fatal(err)
	}
	if carried != 2 || cause != "stalls" {
		t.Errorf("%d events with a transport, cause %q", carried, cause)
	}
	if events != 4 || reason != "stalls" || latency != 304 || !sentAt.Equal(time.UnixMilli(1_765_000_000_000)) {
		t.Errorf("stored %d events, reason %q, latency %d, first at %v", events, reason, latency, sentAt)
	}

	if n, err := db.Prune(ctx, time.Now().Add(-time.Hour)); err != nil || n != 0 {
		t.Errorf("pruning an hour back: %d, %v; want 0", n, err)
	}
	if n, err := db.Prune(ctx, time.Now().Add(time.Minute)); err != nil || n != 4 {
		t.Errorf("pruning everything: %d, %v; want 4", n, err)
	}
}
