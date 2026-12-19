package cliproom

import (
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

const site = "https://zaal.example"

var testDB = pgtest.NewTemplate(auth.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { testDB.Run(m) }

func TestLinks(t *testing.T) {
	for raw, want := range map[string]string{
		site + "/clip.html?id=abcdefghij12&ref=x":                            "clip",
		site + "/clips/abcdefghij12?ref=x":                                   "clip",
		site + "/?broadcast=abc.hang&recording=20261205T211135.123456Z&t=45": "recording",
		site + "/watch/abc/recordings/20261205T211135.123456Z?t=45&utm=x":    "recording",
		site + "/watch/abc/recordings/20261205T211135.123456Z":               "",
		site + "/watch/abc?t=45":                                             "",
		"https://youtube.com/shorts/abcdefghijk":                             "youtube",
		"https://youtu.be/abcdefghijk":                                       "youtube",
		"https://www.youtube.com/watch?v=abcdefghijk":                        "youtube",
		"https://clips.twitch.tv/ThisClip":                                   "twitch",
		"https://www.twitch.tv/room/clip/ThisClip":                           "twitch",
		site + "/?broadcast=abc.hang&recording=20261205T211135Z":             "",
		site + "/clip.html?id=bad":                                           "",
		"https://youtube.com.example/watch?v=abcdefghijk":                    "",
		"https://youtube.com@evil.example/watch?v=abcdefghijk":               "",
		"https://www.twitch.tv/somechannel":                                  "",
		"https://clips.twitch.tv/embed?clip=ThisClip":                        "",
		"https://youtu.be/abcdefghijk%2fmore":                                "",
		"file:///etc/hosts":                                                  "",
	} {
		canonical, kind, err := link(site, raw)
		if kind != want || (err != nil) != (want == "") {
			t.Errorf("%s: %s, %v", raw, kind, err)
		}
		if want == "youtube" && canonical != "https://www.youtube.com/watch?v=abcdefghijk" {
			t.Error(canonical)
		}
	}
}

func TestQueue(t *testing.T) {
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
	owner := user("Owner", "streamer")
	fan := user("Fan", "viewer")
	other := user("Other", "viewer")
	send := func(viewer string, ms int64, url string) (string, error) {
		var text string
		err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			var err error
			text, err = submit(ctx, tx, site, intake.Command{Channel: "owner", Text: "!show " + url, UserID: viewer, ReceivedAtMS: ms})
			return err
		})
		return text, err
	}
	expect := func(viewer string, ms int64, url, want string) {
		t.Helper()
		got, err := send(viewer, ms, url)
		check(err)
		if !strings.Contains(got, want) {
			t.Fatalf("%s: %q, want %q", url, got, want)
		}
	}
	const yt = "https://youtu.be/abcdefghijk"
	expect(fan, 1, yt, "room is closed")
	check(pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		_, err := controlRoom(ctx, tx, intake.Command{Channel: "owner", UserID: owner, Text: "!room open"})
		return err
	}))
	expect(fan, 1, "https://example.org", "unsupported")
	expect(fan, 1, yt, "queued your")
	expect(fan, 30000, yt, "wait")
	expect(other, 10, "https://youtube.com/shorts/abcdefghijk", "Added your vote")
	expect(other, 30010, yt, "already voted")
	_, err := db.Exec(ctx, `INSERT INTO cliproom_items(channel_id,url,kind,submitter)
 SELECT $1,'https://clips.twitch.tv/'||i,'twitch',$2 FROM generate_series(1,198) i`, owner, fan)
	check(err)
	results := make(chan string, 2)
	for i, v := range []string{fan, other} {
		go func() {
			got, err := send(v, 70000, "https://clips.twitch.tv/"+[]string{"One", "Two"}[i])
			if err != nil {
				got = err.Error()
			}
			results <- got
		}()
	}
	if a, b := <-results, <-results; !strings.Contains(a+b, "queue is full") || !strings.Contains(a+b, "queued your") {
		t.Fatalf("%q, %q", a, b)
	}
	expect(fan, 100000, yt, "Added your vote")
	var n, votes int
	check(db.QueryRow(ctx, "SELECT count(*),(SELECT count(*) FROM cliproom_votes) FROM cliproom_items").Scan(&n, &votes))
	if n != 200 || votes != 2 {
		t.Fatalf("queue %d votes %d", n, votes)
	}
	// A room at capacity from before the router upgrade must still accept votes.
	_, err = db.Exec(ctx, "UPDATE cliproom_items SET url=$1,kind='clip' WHERE url=$2", site+"/clip.html?id=abcdefghij12", "https://clips.twitch.tv/1")
	check(err)
	expect(fan, 130000, site+"/clips/abcdefghij12", "Added your vote")
	expect(fan, 160000, site+"/clip.html?id=abcdefghij12", "already voted")
	_, err = db.Exec(ctx, "DELETE FROM users WHERE id=$1", owner)
	check(err)
	check(db.QueryRow(ctx, "SELECT (SELECT count(*) FROM cliproom_votes)+(SELECT count(*) FROM cliproom_items)+(SELECT count(*) FROM cliproom_last_submission)+(SELECT count(*) FROM cliproom_windows)").Scan(&n))
	if n != 0 {
		t.Fatal("room data survived channel deletion")
	}
}
