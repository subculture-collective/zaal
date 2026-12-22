package vod

import (
	"encoding/json"
	"testing"
	"time"
)

func TestFeaturedIsOnlyTheChannelsOwnAndShownThings(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	ct.h.WithStats(ct.pool)
	var list userPlaylist
	body := ct.requestAs(t, "self", "POST", "/api/playlists", `{"title":"Best","visibility":"public"}`, 200)
	if err := json.Unmarshal([]byte(body), &list); err != nil {
		t.Fatal(err)
	}
	shown := func(owner, broadcast, kind, id string) bool {
		t.Helper()
		item, err := ct.c.Featured(t.Context(), owner, broadcast, kind, id)
		if err != nil {
			t.Fatal(err)
		}
		return item != nil
	}
	if !shown(ct.user, "alice.hang", "clip", clip.ID) || shown(ct.user, "bob.hang", "clip", clip.ID) {
		t.Fatal("a clip is featured on its own channel only")
	}
	if !shown(ct.user, "alice.hang", "playlist", list.ID) || shown(ct.other, "alice.hang", "playlist", list.ID) {
		t.Fatal("a playlist is featured by its owner only")
	}
	if shown(ct.user, "alice.hang", "recording", "20200101T000000Z") || shown(ct.user, "alice.hang", "panel", "x") {
		t.Fatal("something that is not there")
	}
	// Listing a recording is what makes it known.
	if _, err := ct.pool.Exec(t.Context(), "INSERT INTO recording_stats (broadcast, recording) VALUES ('alice.hang', $1) ON CONFLICT DO NOTHING", rec); err != nil {
		t.Fatal(err)
	}
	if !shown(ct.user, "alice.hang", "recording", rec) {
		t.Fatal("a finished recording")
	}
	ct.requestAs(t, "self", "PATCH", "/api/playlists/"+list.ID, `{"title":"Best","visibility":"private"}`, 200)
	if shown(ct.user, "alice.hang", "playlist", list.ID) {
		t.Fatal("a private playlist")
	}
	ct.requestAs(t, "self", "DELETE", "/api/clips/"+clip.ID, "", 204)
	if shown(ct.user, "alice.hang", "clip", clip.ID) {
		t.Fatal("a deleted clip")
	}
}
