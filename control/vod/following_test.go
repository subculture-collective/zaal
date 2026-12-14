package vod

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/follow"
)

// indexOnly stores a recording that is just its source index: one 4 s segment, captured at
// capture (none if nil), over once ended or after it was last written long ago.
func indexOnly(ct *clipTest, broadcast, id string, capture *time.Time, ended bool, written time.Time) {
	key := "rec/" + broadcast + "/" + id + "/source/index.json"
	index, _ := json.Marshal(Index{Broadcast: broadcast, Track: "source", Kind: "video", Ended: ended, Segments: []Segment{
		{URI: "000001.m4s", Init: "init-aa.mp4", Timescale: 1, Start: 0, Duration: 4, Capture: capture, Bytes: 1},
	}})
	ct.m.objects[key] = index
	ct.m.modified[key] = written
}

type followingList struct {
	Videos []FollowingVideo `json:"videos"`
}

func (ct *clipTest) followingVideos(t *testing.T) []FollowingVideo {
	t.Helper()
	w := ct.do(http.MethodGet, "/api/following/videos", "")
	var got followingList
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK {
		t.Fatalf("following videos: %d %s", w.Code, w.Body)
	}
	return got.Videos
}

func TestListsFollowedVideos(t *testing.T) {
	ct := newClipTest(t)
	ct.h.WithStats(ct.pool)
	ctx := context.Background()
	if err := follow.Migrate(ctx, ct.pool); err != nil {
		t.Fatal(err)
	}
	channels := map[string]string{}
	for _, name := range []string{"Alice", "Bob", "Carol"} {
		var id string
		if err := ct.pool.QueryRow(ctx, "INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, 'x', 'streamer') RETURNING id",
			strings.ToLower(name)+"@example.com", name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		channels[name] = id
	}
	// The viewer follows Alice and Bob, not Carol.
	for _, name := range []string{"Alice", "Bob"} {
		if _, err := ct.pool.Exec(ctx, "INSERT INTO follows (follower_id, channel_id) VALUES ($1, $2)", ct.user, channels[name]); err != nil {
			t.Fatal(err)
		}
	}

	stamp := func(s string) *time.Time { return at(s) }
	written := clipStart
	// Alice: one with a capture time, one with none (so the time in its name), one still live.
	indexOnly(ct, "alice.hang", "20261205T210000Z", stamp("2026-12-05T21:00:00Z"), true, written)
	indexOnly(ct, "alice.hang", "20261207T080000.5Z", nil, true, written)
	indexOnly(ct, "alice.hang", "20261208T000000Z", stamp("2026-12-08T00:00:00Z"), false, ct.now)
	// Bob's, and Carol's, whom the viewer does not follow.
	indexOnly(ct, "bob.hang", "20261206T000000Z", stamp("2026-12-06T00:00:00Z"), true, written)
	indexOnly(ct, "carol.hang", "20261209T000000Z", stamp("2026-12-09T00:00:00Z"), true, written)
	if _, err := ct.pool.Exec(ctx, `INSERT INTO recording_stats (broadcast, recording, views, title, category) VALUES
		('alice.hang', '20261205T210000Z', 3, 'Rook endgames', 'Chess'),
		('alice.hang', '20261207T080000.5Z', 0, NULL, NULL),
		('alice.hang', '20261208T000000Z', 0, 'Live now', NULL),
		('alice.hang', '20261201T000000Z', 0, 'Not in the bucket', NULL),
		('bob.hang', '20261206T000000Z', 7, 'Bob plays', 'Go'),
		('carol.hang', '20261209T000000Z', 0, 'Carol', NULL)`); err != nil {
		t.Fatal(err)
	}
	clip := func(id, broadcast, title string, created string, mutate string) {
		t.Helper()
		if _, err := ct.pool.Exec(ctx, `INSERT INTO clips (id, user_id, broadcast, recording, duration_ms, renditions, created_at, views, category, title)
			VALUES ($1, $2, $3, '20261205T210000Z', 5000, '[]', $4, 2, 'Chess', $5)`, id, ct.other, broadcast, *at(created), title); err != nil {
			t.Fatal(err)
		}
		if mutate != "" {
			if _, err := ct.pool.Exec(ctx, "UPDATE clips SET "+mutate+" WHERE id = $1", id); err != nil {
				t.Fatal(err)
			}
		}
	}
	clip("aaaaaaaaaaaa", "alice.hang", "A fork", "2026-12-06T12:00:00Z", "")
	clip("bbbbbbbbbbbb", "bob.hang", "", "2026-12-05T12:00:00Z", "")
	// Hidden, gone, deleted, and a channel the viewer does not follow: never listed.
	clip("cccccccccccc", "alice.hang", "Hidden", "2026-12-09T12:00:00Z", "hidden_at = now()")
	clip("dddddddddddd", "alice.hang", "Gone", "2026-12-09T12:00:00Z", "gone_at = now()")
	clip("eeeeeeeeeeee", "bob.hang", "Deleted", "2026-12-09T12:00:00Z", "deleted_at = now(), gone_at = now()")
	clip("ffffffffffff", "carol.hang", "Carol's", "2026-12-09T12:00:00Z", "")

	got := ct.followingVideos(t)
	var order []string
	for _, v := range got {
		order = append(order, v.Kind+":"+v.ID)
	}
	want := []string{
		"recording:20261207T080000.5Z", // 7 Dec, from its name
		"clip:aaaaaaaaaaaa",            // 6 Dec 12:00
		"recording:20261206T000000Z",   // 6 Dec 00:00, Bob's
		"recording:20261205T210000Z",   // 5 Dec 21:00
		"clip:bbbbbbbbbbbb",            // 5 Dec 12:00
	}
	if !slices.Equal(order, want) {
		t.Fatalf("order = %v, want %v", order, want)
	}
	byID := map[string]FollowingVideo{}
	for _, v := range got {
		byID[v.ID] = v
	}
	recording := byID["20261205T210000Z"]
	if recording.Channel != "Alice" || recording.Broadcast != "alice.hang" || recording.Title != "Rook endgames" ||
		recording.Category != "Chess" || recording.Views != 3 || recording.DurationMS != 4000 ||
		!recording.At.Equal(*stamp("2026-12-05T21:00:00Z")) ||
		recording.Page != "/?broadcast=alice.hang&recording=20261205T210000Z" {
		t.Errorf("recording = %+v", recording)
	}
	if v := byID["20261207T080000.5Z"]; !v.At.Equal(time.Date(2026, 12, 7, 8, 0, 0, 500_000_000, time.UTC)) {
		t.Errorf("recording with no clock starts at %v", v.At)
	}
	if c := byID["aaaaaaaaaaaa"]; c.Channel != "Alice" || c.By != "viewer_2" || c.Title != "A fork" || c.Views != 2 ||
		c.DurationMS != 5000 || c.Page != "/clip.html?id=aaaaaaaaaaaa" || !c.At.Equal(*stamp("2026-12-06T12:00:00Z")) {
		t.Errorf("clip = %+v", c)
	}
	if c := byID["bbbbbbbbbbbb"]; c.Channel != "Bob" || c.Title != "" {
		t.Errorf("untitled clip = %+v", c)
	}

	// Unfollowing a channel takes its videos out; following nobody lists none.
	if _, err := ct.pool.Exec(ctx, "DELETE FROM follows WHERE channel_id = $1", channels["Bob"]); err != nil {
		t.Fatal(err)
	}
	for _, v := range ct.followingVideos(t) {
		if v.Broadcast != "alice.hang" {
			t.Errorf("after unfollowing Bob: %+v", v)
		}
	}
	if _, err := ct.pool.Exec(ctx, "DELETE FROM follows"); err != nil {
		t.Fatal(err)
	}
	if got := ct.followingVideos(t); len(got) != 0 {
		t.Errorf("following nobody: %+v", got)
	}
	if w := ct.do(http.MethodGet, "/api/following/videos", ""); !strings.Contains(w.Body.String(), `"videos":[]`) {
		t.Errorf("empty list = %s", w.Body)
	}
}

func TestFollowedVideosAreLimitedAndNeedSignIn(t *testing.T) {
	ct := newClipTest(t)
	ct.h.WithStats(ct.pool)
	ctx := context.Background()
	if err := follow.Migrate(ctx, ct.pool); err != nil {
		t.Fatal(err)
	}
	var channel string
	if err := ct.pool.QueryRow(ctx, "INSERT INTO users (email, name, password_hash, role) VALUES ('a@example.com', 'Alice', 'x', 'streamer') RETURNING id").Scan(&channel); err != nil {
		t.Fatal(err)
	}
	if _, err := ct.pool.Exec(ctx, "INSERT INTO follows (follower_id, channel_id) VALUES ($1, $2)", ct.user, channel); err != nil {
		t.Fatal(err)
	}
	// 60 clips and 30 recordings: the newest 48 of the 90, clips and recordings mixed.
	for i := range 60 {
		if _, err := ct.pool.Exec(ctx, `INSERT INTO clips (id, user_id, broadcast, recording, duration_ms, renditions, created_at)
			VALUES ($1, $2, 'alice.hang', 'r', 1000, '[]', $3)`, fmt.Sprintf("clip%08d", i), ct.other, clipStart.Add(time.Duration(2*i)*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 30 {
		id := clipStart.Add(time.Duration(4*i+1) * time.Hour).Format("20060102T150405Z")
		capture := clipStart.Add(time.Duration(4*i+1) * time.Hour)
		indexOnly(ct, "alice.hang", id, &capture, true, clipStart)
		if _, err := ct.pool.Exec(ctx, "INSERT INTO recording_stats (broadcast, recording) VALUES ('alice.hang', $1)", id); err != nil {
			t.Fatal(err)
		}
	}
	got := ct.followingVideos(t)
	if len(got) != followingListed {
		t.Fatalf("listed %d, want %d", len(got), followingListed)
	}
	if !slices.IsSortedFunc(got, func(a, b FollowingVideo) int { return b.At.Compare(a.At) }) {
		t.Errorf("not newest first")
	}
	kinds := map[string]int{}
	for _, v := range got {
		kinds[v.Kind]++
	}
	if kinds["clip"] == 0 || kinds["recording"] == 0 {
		t.Errorf("kinds = %v", kinds)
	}

	// Signed out is refused.
	w := httptest.NewRecorder()
	ct.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/following/videos", nil))
	if w.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d %s", w.Code, w.Body)
	}
}
