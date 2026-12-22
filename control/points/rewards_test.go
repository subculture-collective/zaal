package points

import (
	"errors"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

func TestRewards(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	owner := account(t, db, "Alice", "streamer")
	viewer := account(t, db, "River", "viewer")
	var id string
	if err := db.QueryRow(ctx, `INSERT INTO point_rewards(channel_id,title,cost,cooldown,stock,allow_text,alert)
 VALUES($1,'Song',77,0,1,true,true) RETURNING id`, owner.ID).Scan(&id); err != nil {
		t.Fatal(err)
	}
	var alerts atomic.Int32
	send := func(channel, kind, value string) {
		// "#77" is how Publish.Amount passes on what the reward cost.
		if channel != owner.ID || kind != "redemption#77" || value != "River redeemed Song" {
			t.Errorf("unexpected alert %s %s %s", channel, kind, value)
		}
		alerts.Add(1)
	}
	buy := func() error { return redeem(ctx, db, viewer, id, uuid.NewString(), "private", send) }
	if err := buy(); !errors.Is(err, ErrInsufficient) {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, "INSERT INTO point_ledger(channel_id,user_id,amount,entry_key,reason) VALUES($1,$2,300,'seed','test')", owner.ID, viewer.ID); err != nil {
		t.Fatal(err)
	}
	race := func(call func() error, refusal string) {
		t.Helper()
		results := make(chan error, 2)
		for range 2 {
			go func() { results <- call() }()
		}
		a, b := <-results, <-results
		if a != nil {
			a, b = b, a
		}
		if a != nil || b == nil || b.Error() != refusal {
			t.Fatalf("concurrent results %v and %v", a, b)
		}
	}
	race(buy, "Sold out.")
	var order, request string
	if err := db.QueryRow(ctx, "SELECT id,request_id FROM point_redemptions").Scan(&order, &request); err != nil {
		t.Fatal(err)
	}
	if err := redeem(ctx, db, viewer, id, request, "private", send); err != nil || alerts.Load() != 1 {
		t.Fatalf("replay: %v alerts %d", err, alerts.Load())
	}
	if err := finishReward(ctx, db, viewer.ID, order, "refund"); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal(err)
	}
	race(func() error { return finishReward(ctx, db, owner.ID, order, "refund") }, pgx.ErrNoRows.Error())
	if got, err := Balance(ctx, db, owner.ID, viewer.ID); err != nil || got != 300 {
		t.Fatalf("refund %d %v", got, err)
	}
	if _, err := db.Exec(ctx, "UPDATE point_rewards SET cooldown=60,stock=0,alert=false"); err != nil {
		t.Fatal(err)
	}
	if err := buy(); err == nil || err.Error() != "Reward on cooldown." {
		t.Fatal(err)
	}
	if _, err := db.Exec(ctx, "UPDATE point_redemptions SET created_at=now()-interval '2 minutes'"); err != nil {
		t.Fatal(err)
	}
	race(buy, "Reward on cooldown.")
	if alerts.Load() != 1 {
		t.Fatal("alert disabled")
	}
	if err := db.QueryRow(ctx, "SELECT id FROM point_redemptions WHERE status='queued'").Scan(&order); err != nil {
		t.Fatal(err)
	}
	if err := finishReward(ctx, db, owner.ID, order, "fulfil"); err != nil {
		t.Fatal(err)
	}
	if err := finishReward(ctx, db, owner.ID, order, "refund"); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal(err)
	}
	if got, err := Balance(ctx, db, owner.ID, viewer.ID); err != nil || got != 223 {
		t.Fatalf("fulfil %d %v", got, err)
	}
}
