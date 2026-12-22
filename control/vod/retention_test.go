package vod

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// written is when the recorder last wrote newManageTest's recording.
var written = clipStart.Add(20 * time.Second)

const retentionPath = "/api/channel/recording-retention"

const day = 24 * time.Hour

type retentionAnswer struct {
	Days         int                         `json:"days"`
	PlatformDays int                         `json:"platform_days"`
	Recordings   map[string]recordingRemoval `json:"recordings"`
}

// retention reads the owner's settings, after putting body if it is not "".
func (ct *clipTest) retention(t *testing.T, body string) retentionAnswer {
	t.Helper()
	method := http.MethodGet
	if body != "" {
		method = http.MethodPut
	}
	w := ct.as("owner", method, retentionPath, body)
	var got retentionAnswer
	if err := json.Unmarshal(w.Body.Bytes(), &got); w.Code != http.StatusOK || err != nil {
		t.Fatalf("%s %s: %d %s %v", method, body, w.Code, w.Body, err)
	}
	return got
}

// expireAt runs the daily job at a time, and reports whether the recording is still listed.
func (ct *clipTest) expireAt(t *testing.T, at time.Time) bool {
	t.Helper()
	ct.now = at
	if err := ct.h.Expire(context.Background()); err != nil {
		t.Fatal(err)
	}
	ct.h.forget("alice.hang", rec)
	return len(ct.listed(t, "owner")) == 1
}

func TestKeepsRecordingsUntilDeletedUnlessTheStreamerChooses(t *testing.T) {
	ct := newManageTest(t)
	before := len(ct.m.objects)
	// Nothing chosen, and then "until deleted" chosen: the bucket's own rule is all there is.
	for _, body := range []string{"", `{"days":0}`} {
		if got := ct.retention(t, body); got.Days != 0 || got.PlatformDays != 30 || !got.Recordings[rec].At.Equal(written.Add(30*day)) {
			t.Errorf("%q: %+v", body, got)
		}
		if !ct.expireAt(t, written.Add(400*day)) || len(ct.m.objects) != before {
			t.Errorf("%q: deleted", body)
		}
		ct.now = clipStart.Add(time.Hour)
	}
}

func TestDeletesRecordingsPastTheChannelsLimit(t *testing.T) {
	ct := newManageTest(t)
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	ct.listed(t, "")
	if got := ct.retention(t, `{"days":7}`); got.Days != 7 || !got.Recordings[rec].At.Equal(written.Add(7*day)) {
		t.Errorf("set: %+v", got)
	}
	if !ct.expireAt(t, written.Add(7*day-time.Second)) {
		t.Fatal("deleted before its time")
	}
	if ct.expireAt(t, written.Add(7*day)) {
		t.Fatal("not deleted")
	}
	// It goes as it would if its streamer deleted it: what the clip plays stays.
	ct.status(t, "owner", http.MethodGet, recordingPath+"/index.m3u8", "", http.StatusNotFound)
	ct.status(t, "", http.MethodGet, "/api/clips/"+clip.ID+"/source/index.m3u8", "", http.StatusOK)
	if _, ok := ct.m.objects["rec/alice.hang/"+rec+"/source/000001.m4s"]; !ok {
		t.Error("the clip's media is gone")
	}
	for _, key := range []string{"/source/000004.m4s", "/source/index.json"} {
		if _, ok := ct.m.objects["rec/alice.hang/"+rec+key]; ok {
			t.Errorf("%s is still there", key)
		}
	}
}

func TestANewLimitWaitsADay(t *testing.T) {
	ct := newManageTest(t)
	chosen := written.Add(20 * day)
	ct.now = chosen
	// Saving the same limit again does not put the day off.
	ct.retention(t, `{"days":7}`)
	ct.now = chosen.Add(time.Hour)
	if got := ct.retention(t, `{"days":7}`); !got.Recordings[rec].At.Equal(chosen.Add(day)) {
		t.Errorf("due %v, want %v", got.Recordings[rec].At, chosen.Add(day))
	}
	if !ct.expireAt(t, chosen.Add(day-time.Second)) {
		t.Fatal("deleted inside the day")
	}
	if ct.expireAt(t, chosen.Add(day)) {
		t.Fatal("not deleted after the day")
	}
}

func TestHighlightsKeepARecording(t *testing.T) {
	ct := newManageTest(t)
	kept := ct.highlight(t, 0, 5000, "Keep")
	got := ct.retention(t, `{"days":7}`)
	if r := got.Recordings[rec]; !r.Highlighted || !r.At.Equal(written.Add(30*day)) {
		t.Errorf("with a highlight: %+v", r)
	}
	if !ct.expireAt(t, written.Add(29*day)) || len(ct.highlighted(t, "")) != 1 {
		t.Fatal("a highlighted recording was deleted")
	}
	// Highlighted between the job's look at the age and its mark: the mark looks again.
	if marked, err := ct.h.markDeleted(context.Background(), "alice.hang", rec, true); marked || err != nil {
		t.Errorf("marked: %v %v", marked, err)
	}
	ct.status(t, "owner", http.MethodDelete, "/api/highlights/"+kept.ID, "", http.StatusNoContent)
	if ct.expireAt(t, written.Add(29*day)) {
		t.Error("not deleted once its highlight was removed")
	}
	// And nothing is cut from a recording once it is marked.
	err := whileKept(context.Background(), ct.pool, "alice.hang", rec, func(pgx.Tx) error {
		t.Error("ran for a deleted recording")
		return nil
	})
	if !errors.Is(err, errNoRecording) {
		t.Errorf("cut from a deleted recording: %v", err)
	}
}

func TestTheBucketsRuleCapsAChannelsLimit(t *testing.T) {
	ct := newManageTest(t)
	got := ct.retention(t, `{"days":60}`)
	if at := got.Recordings[rec].At; !at.Equal(written.Add(30 * day)) {
		t.Errorf("60 days: removed %v, want %v", at, written.Add(30*day))
	}
	// The bucket's rule does that, not the daily job, which would otherwise cut 60 days to 30.
	if !ct.expireAt(t, written.Add(60*day-time.Second)) {
		t.Error("the job deleted it before the channel's limit")
	}
	if ct.expireAt(t, written.Add(60*day)) {
		t.Error("not deleted at the channel's limit")
	}
}

func TestExpiresEveryRecordingByWhenItWasWritten(t *testing.T) {
	ct := newManageTest(t)
	ct.retention(t, `{"days":14}`)
	now := written.Add(14 * day)
	// More than the list shows, all old; one whose name says it is old, as a publisher with a
	// wrong clock makes it, but which was just written; and one with no index yet.
	for i := range MaxListed + 5 {
		key := fmt.Sprintf("rec/alice.hang/20260101T0000%02dZ/source/index.json", i)
		ct.m.objects[key], ct.m.modified[key] = []byte("{}"), written
	}
	recent, unindexed := "rec/alice.hang/20000101T000000Z/source/index.json", "rec/alice.hang/20000102T000000Z/source/000001.m4s"
	ct.m.objects[recent], ct.m.modified[recent] = []byte("{}"), now.Add(-time.Hour)
	ct.m.objects[unindexed], ct.m.modified[unindexed] = []byte("x"), written
	ct.now = now
	if err := ct.h.Expire(context.Background()); err != nil {
		t.Fatal(err)
	}
	for key := range ct.m.objects {
		if key != recent && key != unindexed {
			t.Errorf("left: %s", key)
		}
	}
	if len(ct.m.objects) != 2 {
		t.Errorf("%d objects left, want the two", len(ct.m.objects))
	}
}

func TestAViewersSettingDeletesNothing(t *testing.T) {
	ct := newManageTest(t)
	ct.retention(t, `{"days":7}`)
	if _, err := ct.pool.Exec(context.Background(), "UPDATE users SET role = 'viewer' WHERE id = $1", ct.owner); err != nil {
		t.Fatal(err)
	}
	ct.now = written.Add(20 * day)
	before := len(ct.m.objects)
	if err := ct.h.Expire(context.Background()); err != nil || len(ct.m.objects) != before {
		t.Errorf("expire: %v, %d objects of %d", err, len(ct.m.objects), before)
	}
}

func TestOnlyAStreamerSetsRetention(t *testing.T) {
	ct := newManageTest(t)
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		ct.status(t, "", method, retentionPath, `{"days":7}`, http.StatusUnauthorized)
		ct.status(t, "x", method, retentionPath, `{"days":7}`, http.StatusForbidden)
	}
	for _, body := range []string{`{}`, `{"days":1}`, `{"days":-7}`, `{"days":"7"}`, `{`} {
		ct.status(t, "owner", http.MethodPut, retentionPath, body, http.StatusBadRequest)
	}
	// An admin's limit is their own channel's, not this one's.
	ct.status(t, "admin", http.MethodPut, retentionPath, `{"days":7}`, http.StatusOK)
	if !ct.expireAt(t, written.Add(20*day)) {
		t.Error("another channel's limit deleted it")
	}
}
