package cliproom

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func TestClearPending(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	user := func(name, role string) string {
		var id string
		check(db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, role, name+"@example.com").Scan(&id))
		return id
	}
	owner, other := user("Owner", "streamer"), user("Other", "streamer")
	fan, viewer := user("Fan", "viewer"), user("Viewer", "viewer")
	start := time.Now().Add(-time.Hour).Truncate(time.Millisecond)
	_, err := db.Exec(ctx, "INSERT INTO cliproom_windows(channel_id,opened_at) VALUES($1,$2)", owner, start)
	check(err)
	submitAt := func(at time.Duration, slug, want string) {
		check(pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			reply, err := submit(ctx, tx, site, intake.Command{Channel: "owner", UserID: fan, Text: "!clip https://clips.twitch.tv/" + slug, ReceivedAtMS: start.Add(at).UnixMilli()})
			if err == nil && reply != want {
				t.Errorf("%s: got reply %q, want %q", slug, reply, want)
			}
			return err
		}))
	}
	submitAt(time.Second, "First", "queued your link.")
	submitAt(time.Minute, "Second", "queued your link.")
	_, err = db.Exec(ctx, `INSERT INTO cliproom_items(channel_id,submitter,url,kind,approved,submitted_at) VALUES
 ($1,$3,'approved','twitch',true,$5),($1,$4,'viewer','twitch',false,$5),($2,$3,'elsewhere','twitch',false,$5)`, owner, other, fan, viewer, start)
	check(err)
	_, err = db.Exec(ctx, "INSERT INTO cliproom_votes SELECT id,$1 FROM cliproom_items", viewer)
	check(err)
	counts := func(items, votes int) {
		t.Helper()
		var n, v int
		check(db.QueryRow(ctx, "SELECT count(*),(SELECT count(*) FROM cliproom_votes) FROM cliproom_items").Scan(&n, &v))
		if n != items || v != votes {
			t.Fatalf("got %d items and %d votes, want %d and %d", n, v, items, votes)
		}
	}
	event := chat.Event{Channel: "chat:owner.hang", UserID: fan, AtMS: start.Add(3 * time.Minute).UnixMilli()}
	for _, kind := range []string{"delete", "unban"} {
		event.Type = kind
		check(clearPending(ctx, db, event))
		counts(5, 5)
	}
	event.Type = "timeout"
	// A desk edit owns the room until it commits. Let the first delivery
	// expire waiting for the lock, then retry the same event.
	check(pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if err := lockRoom(ctx, tx, owner); err != nil {
			return err
		}
		op, cancel := context.WithTimeout(ctx, 150*time.Millisecond)
		defer cancel()
		if err := clearPending(op, db, event); err == nil || op.Err() == nil {
			t.Errorf("expected delivery to time out on the room lock, got %v", err)
		}
		return nil
	}))
	counts(5, 5)
	check(clearPending(ctx, db, event))
	counts(3, 3)
	submitAt(2*time.Minute, "Delayed", "")
	counts(3, 3)
	submitAt(4*time.Minute, "Later", "queued your link.")
	check(clearPending(ctx, db, event))
	counts(4, 3)
	event.Type = "ban"
	event.AtMS = start.Add(5 * time.Minute).UnixMilli()
	check(clearPending(ctx, db, event))
	counts(3, 3)
	var kept []string
	check(db.QueryRow(ctx, "SELECT array_agg(url ORDER BY url) FROM cliproom_items").Scan(&kept))
	if len(kept) != 3 || kept[0] != "approved" || kept[1] != "elsewhere" || kept[2] != "viewer" {
		t.Fatal(kept)
	}
}
