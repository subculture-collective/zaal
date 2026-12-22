package vod

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
)

func highlightBody(start, end int, title string) string {
	body, _ := json.Marshal(map[string]any{"broadcast": "alice.hang", "recording": rec, "start_ms": start, "end_ms": end, "title": title})
	return string(body)
}

func (ct *clipTest) highlighted(t *testing.T, who string) []Highlight {
	t.Helper()
	w := ct.as(who, http.MethodGet, "/api/highlights?broadcast=alice.hang", "")
	var list struct{ Highlights []Highlight }
	if err := json.Unmarshal(w.Body.Bytes(), &list); w.Code != http.StatusOK || err != nil {
		t.Fatalf("highlights: %d %s %v", w.Code, w.Body, err)
	}
	return list.Highlights
}

// highlight keeps a stretch of the test recording as its streamer.
func (ct *clipTest) highlight(t *testing.T, start, end int, title string) Highlight {
	t.Helper()
	w := ct.as("owner", http.MethodPost, "/api/highlights", highlightBody(start, end, title))
	var made Highlight
	if err := json.Unmarshal(w.Body.Bytes(), &made); w.Code != http.StatusCreated || err != nil {
		t.Fatalf("create: %d %s %v", w.Code, w.Body, err)
	}
	return made
}

func TestKeepsAHighlightWithoutCopyingMedia(t *testing.T) {
	ct := newManageTest(t)
	before := ct.objects(t)
	made := ct.highlight(t, 1000, 9000, " The boss fight ")
	if got := ct.highlighted(t, ""); len(got) != 1 || got[0].ID != made.ID || got[0].Title != "The boss fight" ||
		got[0].StartMS != 1000 || got[0].EndMS != 9000 || got[0].Recording != rec || got[0].Poster == "" || got[0].Hidden {
		t.Errorf("listed: %+v", got)
	}
	if after := ct.objects(t); !slices.Equal(before, after) {
		t.Errorf("the bucket changed: %v", after)
	}
}

func TestChecksAHighlight(t *testing.T) {
	ct := newManageTest(t)
	length := int(playable(mustIndex(t, ct).Segments).Milliseconds())
	for _, body := range []string{
		highlightBody(-1, 5000, "a"),
		highlightBody(5000, 5000, "a"),
		highlightBody(5000, 5500, "a"),
		highlightBody(0, int(MaxHighlight.Milliseconds())+1, "a"),
		highlightBody(0, length+1000, "a"),
		highlightBody(length, length+5000, "a"),
		highlightBody(0, 5000, " "),
		highlightBody(0, 5000, strings.Repeat("a", 141)),
		`{`,
	} {
		ct.status(t, "owner", http.MethodPost, "/api/highlights", body, http.StatusBadRequest)
	}
	for who, want := range map[string]int{"": http.StatusUnauthorized, "x": http.StatusForbidden, "admin": http.StatusForbidden} {
		ct.status(t, who, http.MethodPost, "/api/highlights", highlightBody(0, 5000, "a"), want)
	}
	if got := ct.highlighted(t, ""); len(got) != 0 {
		t.Errorf("after the refusals: %+v", got)
	}
	// An end typed from a rounded length stops at the recording's.
	if made := ct.highlight(t, 0, length+999, "All of it"); made.EndMS != int64(length) {
		t.Errorf("end = %d, want %d", made.EndMS, length)
	}
	clipRecording(ct.m, 4, 4, false, ct.now)
	ct.h.forget("alice.hang", rec)
	ct.status(t, "owner", http.MethodPost, "/api/highlights", highlightBody(0, 5000, "a"), http.StatusConflict)
}

func mustIndex(t *testing.T, ct *clipTest) *Index {
	t.Helper()
	index, err := ct.h.finishedIndex(t.Context(), "alice.hang", rec, sourceRendition)
	if err != nil {
		t.Fatal(err)
	}
	return index
}

func TestHighlightsFollowTheirRecording(t *testing.T) {
	ct := newManageTest(t)
	ct.highlight(t, 0, 5000, "Kept")

	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":true}`, http.StatusNoContent)
	if got := ct.highlighted(t, ""); len(got) != 0 {
		t.Errorf("of a hidden recording, to anyone: %+v", got)
	}
	if got := ct.highlighted(t, "owner"); len(got) != 1 || !got[0].Hidden {
		t.Errorf("of a hidden recording, to its streamer: %+v", got)
	}
	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":false}`, http.StatusNoContent)

	ct.status(t, "owner", http.MethodDelete, recordingPath, "", http.StatusNoContent)
	var rows int
	if err := ct.pool.QueryRow(t.Context(), "SELECT count(*) FROM highlights").Scan(&rows); err != nil || rows != 0 {
		t.Errorf("rows after deleting the recording: %d %v", rows, err)
	}
}

func TestHighlightsOfARecordingTheBucketDroppedAreNotListed(t *testing.T) {
	ct := newManageTest(t)
	ct.highlight(t, 0, 5000, "Old")
	// The bucket's lifecycle rule tells nobody.
	for _, name := range ct.objects(t) {
		if err := ct.m.Delete(t.Context(), "rec/alice.hang/"+rec+"/"+name); err != nil {
			t.Fatal(err)
		}
	}
	ct.h.forget("alice.hang", rec)
	if got := ct.highlighted(t, ""); len(got) != 0 {
		t.Errorf("listed: %+v", got)
	}
}

func TestOnlyTheStreamerRemovesAHighlight(t *testing.T) {
	ct := newManageTest(t)
	made := ct.highlight(t, 0, 5000, "Kept")
	path := "/api/highlights/" + made.ID
	for who, want := range map[string]int{"": http.StatusUnauthorized, "x": http.StatusForbidden, "admin": http.StatusForbidden} {
		ct.status(t, who, http.MethodDelete, path, "", want)
	}
	ct.status(t, "owner", http.MethodDelete, path, "", http.StatusNoContent)
	ct.status(t, "owner", http.MethodDelete, path, "", http.StatusNotFound)
	if got := ct.highlighted(t, ""); len(got) != 0 {
		t.Errorf("listed: %+v", got)
	}
	// The recording stays.
	ct.status(t, "", http.MethodGet, recordingPath+"/index.m3u8", "", http.StatusOK)
}
