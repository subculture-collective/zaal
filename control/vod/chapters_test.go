package vod

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func TestChapterOffset(t *testing.T) {
	start := clipStart
	later := start.Add(11 * time.Second)
	segments := []Segment{
		{Start: 500, Timescale: 100, Duration: 400, Capture: &start},
		{Start: 1500, Timescale: 100, Duration: 400, Capture: &later},
		{Start: 1900, Timescale: 100, Duration: 400},
	}
	// The HLS gap counts towards the seek position. The segment's own
	// capture clock, not its presentation timestamp, locates the picture.
	for ms, want := range map[int]int64{-1: -1, 0: 0, 3250: 3250, 4000: -1, 8200: -1, 11750: 10750, 15000: -1, 16000: -1} {
		got, ok := chapterOffset(segments, start.Add(time.Duration(ms)*time.Millisecond))
		if ok != (want >= 0) || ok && got != want {
			t.Errorf("play at %d ms: got %d, %t; want %d", ms, got, ok, want)
		}
	}
}

func TestRecordingChapters(t *testing.T) {
	ct := newClipTest(t)
	ct.ownerOf(t)
	ct.h.WithStats(ct.pool)
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	resolve := func() { t.Helper(); check(ct.h.resolveChapters(ctx)) }
	const broadcast = "alice.hang"
	markAt := func(name, title string, ms int) string {
		t.Helper()
		var id string
		check(ct.pool.QueryRow(ctx, `INSERT INTO vod_chapters(item_id,channel_id,broadcast,title,played_at)
 VALUES(gen_random_uuid(),$1,$2,$3,$4) RETURNING item_id`, ct.owner, name, title, clipStart.Add(time.Duration(ms)*time.Millisecond)).Scan(&id))
		return id
	}
	list := func(live bool, n int) {
		t.Helper()
		path := "/api/vods?broadcast=" + broadcast
		if live {
			path += "&live=1"
		}
		w := ct.do("GET", path, "")
		var got struct{ Recordings []Recording }
		check(json.Unmarshal(w.Body.Bytes(), &got))
		if w.Code != 200 || len(got.Recordings) != 1 || got.Recordings[0].Live != live || len(got.Recordings[0].Chapters) != n || strings.Contains(w.Body.String(), "item_id") {
			t.Fatalf("list: %d %s", w.Code, w.Body)
		}
	}
	ct.now = clipStart.Add(7 * time.Second)
	clipRecording(ct.m, 1, 0, false, ct.now)
	id := markAt(broadcast, "Second", 6500)
	markAt(broadcast, "First", 1250)
	markAt("other.hang", "Different channel", 1250)
	markAt(broadcast, "Before recording", -1)
	resolve()
	list(true, 1)
	// The next segment exists only in object metadata, not index.json.
	ct.now = ct.now.Add(4 * time.Second)
	clipRecording(ct.m, 2, 0, false, ct.now)
	resolve()
	resolve()
	list(true, 2)
	ct.now = ct.now.Add(time.Minute)
	clipRecording(ct.m, 2, 2, true, ct.now)
	// A final play may still be pending when the recorder closes.
	markAt(broadcast, "Last", 7900)
	markAt(broadcast, "After recording", 8000)
	resolve()
	list(false, 3)
	got, err := ct.h.Chapters(ctx, broadcast, []string{rec})
	check(err)
	cs := got[rec]
	if len(cs) != 3 || cs[0].Title != "First" || cs[0].OffsetMS != 1250 ||
		cs[1] != (Chapter{ItemID: id, Title: "Second", OffsetMS: 6500}) ||
		cs[2].Title != "Last" || cs[2].OffsetMS != 7900 {
		t.Fatalf("chapters: %+v", cs)
	}
	var count int
	check(ct.pool.QueryRow(ctx, "SELECT count(*) FROM vod_chapters").Scan(&count))
	if count != 3 {
		t.Fatalf("still holding unmatched plays: %d", count)
	}
	_, err = ct.pool.Exec(ctx, "DELETE FROM users WHERE id=$1", ct.owner)
	check(err)
	check(ct.pool.QueryRow(ctx, "SELECT count(*) FROM vod_chapters").Scan(&count))
	if count != 0 {
		t.Fatal("chapters outlived channel")
	}
}
