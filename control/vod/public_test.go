package vod

import (
	"testing"
	"time"
)

func TestPublicRecording(t *testing.T) {
	ct := newClipTest(t)
	ct.h.WithStats(ct.pool)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	get := func(broadcast, id string) *Recording {
		t.Helper()
		recording, err := ct.h.Public(t.Context(), broadcast, id)
		if err != nil {
			t.Fatal(err)
		}
		return recording
	}

	// Invented addresses do not reach the bucket.
	if get("alice.hang", rec) != nil || get("alice.hang", "../x") != nil || get("../x", rec) != nil || ct.m.heads+ct.m.gets != 0 {
		t.Fatalf("a recording with no row: %d heads, %d gets", ct.m.heads, ct.m.gets)
	}
	if _, err := ct.pool.Exec(t.Context(), "INSERT INTO recording_stats (broadcast, recording, title, category) VALUES ('alice.hang', $1, 'Any%', 'Chess')", rec); err != nil {
		t.Fatal(err)
	}
	got := get("alice.hang", rec)
	if got == nil || got.Title != "Any%" || got.Category != "Chess" || got.Poster != recordingPosterURL("alice.hang", rec) ||
		got.StartedAt == nil || got.StartedAt.Format("20060102T150405") != rec[:15] {
		t.Fatalf("recording = %+v", got)
	}
	if ct.m.gets != 0 {
		t.Errorf("read the index of an old recording")
	}
	var views int
	if err := ct.pool.QueryRow(t.Context(), "SELECT views FROM recording_stats").Scan(&views); err != nil || views != 0 {
		t.Errorf("views = %d %v", views, err)
	}

	// In progress, then just ended, then deleted although its index is remembered.
	index := "rec/alice.hang/" + rec + "/source/index.json"
	clipRecording(ct.m, 4, 4, false, ct.now)
	if get("alice.hang", rec) != nil {
		t.Error("a recording in progress")
	}
	ct.now = ct.now.Add(liveTTL + time.Second)
	clipRecording(ct.m, 4, 4, true, ct.now)
	if get("alice.hang", rec) == nil {
		t.Error("a recording that just ended is missing")
	}
	delete(ct.m.objects, index)
	if get("alice.hang", rec) != nil {
		t.Error("a deleted recording")
	}
}

func TestPublicClip(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000,"title":"Final"}`)
	get := func() *Clip {
		t.Helper()
		got, err := ct.c.Public(t.Context(), clip.ID)
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got := get(); got == nil || got.Title != "Final" || got.By != "viewer_1" || got.Poster != clip.Poster {
		t.Fatalf("clip = %+v", got)
	}
	var views int
	if err := ct.pool.QueryRow(t.Context(), "SELECT views FROM clips").Scan(&views); err != nil || views != 0 {
		t.Errorf("views = %d %v", views, err)
	}
	for _, set := range []string{"hidden_at = now()", "hidden_at = NULL, gone_at = now()", "gone_at = now(), deleted_at = now()"} {
		if _, err := ct.pool.Exec(t.Context(), "UPDATE clips SET "+set); err != nil {
			t.Fatal(err)
		}
		if get() != nil {
			t.Errorf("a clip with %s", set)
		}
	}
	if _, err := ct.pool.Exec(t.Context(), "UPDATE clips SET gone_at = NULL, deleted_at = NULL"); err != nil {
		t.Fatal(err)
	}
	// The recording was deleted since the clip was last checked.
	delete(ct.m.objects, "rec/alice.hang/"+rec+"/source/000001.m4s")
	ct.now = ct.now.Add(checkOnOpen + time.Minute)
	if get() != nil {
		t.Error("a clip whose recording is gone")
	}
	for _, id := range []string{"AAAAAAAAAAAA", "nope", ""} {
		if got, err := ct.c.Public(t.Context(), id); got != nil || err != nil {
			t.Errorf("clip %q = %v %v", id, got, err)
		}
	}
}
