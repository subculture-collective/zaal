package history

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/channel"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/follow"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/qoe"
	"github.com/subculture-collective/zaal/control/vod"
)

var historyDB = pgtest.NewTemplate(auth.Migrate, vod.Migrate, follow.Migrate, qoe.Migrate, Migrate)

func TestMain(m *testing.M) { historyDB.Run(m) }

var start = time.Date(2026, 12, 5, 21, 0, 0, 0, time.UTC)

type historyTest struct {
	t    *testing.T
	pool *pgxpool.Pool
	r    *Recorder
	now  time.Time

	channels  []directory.Channel
	liveErr   error
	recording string
}

func newHistoryTest(t *testing.T) *historyTest {
	ht := &historyTest{t: t, pool: historyDB.Pool(t), now: start}
	ht.restart()
	return ht
}

// restart is a new process over the same database.
func (ht *historyTest) restart() {
	ht.r = New(ht.pool, func(context.Context) ([]directory.Channel, error) { return ht.channels, ht.liveErr })
	ht.r.now = func() time.Time { return ht.now }
	ht.r.Recording = func(context.Context, string) (string, error) { return ht.recording, nil }
}

func (ht *historyTest) live(viewers int) {
	ht.channels = []directory.Channel{{Broadcast: "alice.hang", Viewers: viewers, StartedAt: ht.now,
		Stream: channel.Stream{Title: "Night drive", Category: "Music"}}}
}

// at samples at offset after start.
func (ht *historyTest) at(offset time.Duration) {
	ht.t.Helper()
	ht.now = start.Add(offset)
	if err := ht.r.sample(ht.t.Context()); err != nil {
		ht.t.Fatal(err)
	}
}

func (ht *historyTest) exec(query string, args ...any) {
	ht.t.Helper()
	if _, err := ht.pool.Exec(ht.t.Context(), query, args...); err != nil {
		ht.t.Fatal(err)
	}
}

type session struct {
	Title, Category, Recording string
	Started                    time.Time
	Ended                      *time.Time
}

func (ht *historyTest) sessions() []session {
	ht.t.Helper()
	rows, _ := ht.pool.Query(ht.t.Context(), `SELECT title, category, coalesce(recording, ''), started_at, ended_at
		FROM broadcast_sessions ORDER BY id`)
	got, err := pgx.CollectRows(rows, pgx.RowToStructByPos[session])
	if err != nil {
		ht.t.Fatal(err)
	}
	return got
}

type minute struct {
	Viewers                 int
	Follows, Clips, Message *int
}

func (ht *historyTest) minutes() []minute {
	ht.t.Helper()
	rows, _ := ht.pool.Query(ht.t.Context(), `SELECT viewers, follows, clips, chat_messages
		FROM broadcast_minutes ORDER BY session_id, minute`)
	got, err := pgx.CollectRows(rows, pgx.RowToStructByPos[minute])
	if err != nil {
		ht.t.Fatal(err)
	}
	return got
}

func is(n *int, want int) bool { return n != nil && *n == want }

func TestRecordsABroadcastByMinute(t *testing.T) {
	ht := newHistoryTest(t)
	ht.exec(`INSERT INTO users (email, name, password_hash, role) VALUES
		('a@example.com', 'Alice', 'x', 'streamer'), ('v@example.com', 'viewer', 'x', 'viewer'),
		('w@example.com', 'other', 'x', 'viewer')`)
	// One follow and one clip in the first minute, one of each after the
	// broadcast and one for another channel.
	ht.exec(`INSERT INTO follows (follower_id, channel_id, created_at)
		SELECT v.id, a.id, $1::timestamptz FROM users v, users a WHERE v.name = 'viewer' AND a.name = 'Alice'
		UNION ALL SELECT v.id, a.id, $2 FROM users v, users a WHERE v.name = 'other' AND a.name = 'Alice'`,
		start.Add(30*time.Second), start.Add(time.Hour))
	ht.exec(`INSERT INTO clips (id, user_id, broadcast, recording, duration_ms, renditions, created_at)
		SELECT c.id, u.id, c.broadcast, 'r', 1000, '{}', c.at FROM users u, (VALUES
			('one', 'alice.hang', $1::timestamptz), ('late', 'alice.hang', $2), ('bob', 'bob.hang', $1)) c(id, broadcast, at)
		WHERE u.name = 'viewer'`, start.Add(20*time.Second), start.Add(time.Hour))
	var asked [][2]time.Time
	ht.r.Messages = func(_ context.Context, b string, from, to time.Time) (int, error) {
		if b != "alice.hang" {
			t.Fatal(b)
		}
		asked = append(asked, [2]time.Time{from, to})
		return 7, nil
	}

	ht.live(2)
	ht.recording = "first"
	ht.at(5 * time.Second)
	ht.channels[0].Viewers = 5
	ht.at(15 * time.Second)
	// A later title does not change what the broadcast started with.
	ht.channels[0].Viewers, ht.channels[0].Title = 3, "Another"
	ht.at(25 * time.Second)
	ht.at(65 * time.Second)
	// It goes; the minutes are counted once it is clear that it ended.
	ht.channels = nil
	ht.at(2 * time.Minute)
	if got := ht.sessions(); len(got) != 1 || got[0].Ended != nil {
		t.Fatalf("within grace: %+v", got)
	}
	ht.at(10 * time.Minute)

	got := ht.sessions()
	if len(got) != 1 || got[0].Title != "Night drive" || got[0].Category != "Music" || got[0].Recording != "first" ||
		!got[0].Started.Equal(start) || got[0].Ended == nil || !got[0].Ended.Equal(start.Add(65*time.Second)) {
		t.Fatalf("session: %+v", got)
	}
	m := ht.minutes()
	if len(m) != 2 || m[0].Viewers != 5 || !is(m[0].Follows, 1) || !is(m[0].Clips, 1) || !is(m[0].Message, 7) ||
		m[1].Viewers != 3 || !is(m[1].Follows, 0) || !is(m[1].Clips, 0) || !is(m[1].Message, 7) {
		t.Fatalf("minutes: %+v", m)
	}
	// The last minute is asked about only as far as the broadcast went.
	if len(asked) != 2 || !asked[0][0].Equal(start) || !asked[0][1].Equal(start.Add(time.Minute)) ||
		!asked[1][1].Equal(start.Add(65*time.Second)) {
		t.Fatalf("asked %v", asked)
	}
}

func TestSplitsBroadcasts(t *testing.T) {
	ht := newHistoryTest(t)
	ht.live(1)
	ht.at(0)
	// The relay cannot be asked: nothing ends.
	ht.liveErr = errors.New("down")
	ht.now = start.Add(10 * time.Minute)
	if err := ht.r.sample(t.Context()); err == nil {
		t.Fatal("no error")
	}
	if got := ht.sessions(); len(got) != 1 || got[0].Ended != nil {
		t.Fatalf("relay down: %+v", got)
	}
	// Not recorded and unseen for longer than grace: a new broadcast.
	ht.liveErr = nil
	ht.live(1)
	ht.at(10 * time.Minute)
	if got := ht.sessions(); len(got) != 2 || got[0].Ended == nil || !got[0].Ended.Equal(start) || got[1].Ended != nil {
		t.Fatalf("after a gap: %+v", got)
	}
	// The recording is noticed once it starts.
	ht.recording = "first"
	ht.at(10*time.Minute + 10*time.Second)
	if got := ht.sessions(); len(got) != 2 || got[1].Recording != "first" {
		t.Fatalf("recording: %+v", got)
	}
	// However long the process was away, the same recording is the same broadcast.
	ht.restart()
	ht.at(20 * time.Minute)
	if got := ht.sessions(); len(got) != 2 || got[1].Ended != nil {
		t.Fatalf("restart: %+v", got)
	}
	// A new recording is a new broadcast, even with no gap seen.
	ht.recording = "second"
	ht.at(21 * time.Minute)
	got := ht.sessions()
	if len(got) != 3 || got[1].Ended == nil || !got[1].Ended.Equal(start.Add(21*time.Minute)) ||
		got[2].Recording != "second" || !got[2].Started.Equal(start.Add(21*time.Minute)) {
		t.Fatalf("new recording: %+v", got)
	}
}

func TestCountsWithoutTheChatInTheEnd(t *testing.T) {
	ht := newHistoryTest(t)
	ht.r.Messages = func(context.Context, string, time.Time, time.Time) (int, error) { return 0, errors.New("down") }
	ht.live(1)
	ht.at(0)
	ht.channels = nil
	ht.now = start.Add(10 * time.Minute)
	if err := ht.r.sample(t.Context()); err == nil {
		t.Fatal("no error")
	}
	if m := ht.minutes(); len(m) != 1 || m[0].Follows != nil {
		t.Fatalf("chat down: %+v", m)
	}
	// Past giving up, it is counted without the chat.
	ht.now = start.Add(2 * time.Hour)
	if err := ht.r.sample(t.Context()); err == nil {
		t.Fatal("no error")
	}
	ht.at(2*time.Hour + every)
	if m := ht.minutes(); !is(m[0].Follows, 0) || m[0].Message != nil {
		t.Fatalf("given up: %+v", m)
	}
}
