package vod

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
)

// newManageTest is a clip test with a finished recording of four segments, whose channel's
// streamer is the cookie "owner". The cookie "admin" is an admin of another channel.
func newManageTest(t *testing.T) *clipTest {
	t.Helper()
	ct := newClipTest(t)
	ct.ownerOf(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	ct.h.WithStats(ct.pool).WithUsers(func(r *http.Request) (*auth.User, error) {
		return map[string]*auth.User{
			"__Host-session=owner": {ID: ct.owner, Name: "Alice", Role: auth.Streamer},
			"__Host-session=admin": {ID: ct.other, Name: "viewer_2", Role: auth.Admin},
			"__Host-session=x":     {ID: ct.user, Name: "viewer_1", Role: auth.Viewer},
		}[r.Header.Get("Cookie")], nil
	})
	ct.h.spawn = func(f func()) { f() }
	return ct
}

// as sends a request signed in as the cookie names, or signed out with "".
func (ct *clipTest) as(who, method, target, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, strings.NewReader(body))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if who != "" {
		req.Header.Set("Cookie", "__Host-session="+who)
	}
	w := httptest.NewRecorder()
	ct.mux.ServeHTTP(w, req)
	return w
}

const recordingPath = "/api/vods/alice.hang/" + rec

func (ct *clipTest) listed(t *testing.T, who string) []Recording {
	t.Helper()
	w := ct.as(who, http.MethodGet, "/api/vods?broadcast=alice.hang", "")
	var list struct{ Recordings []Recording }
	if err := json.Unmarshal(w.Body.Bytes(), &list); w.Code != http.StatusOK || err != nil {
		t.Fatalf("list: %d %s %v", w.Code, w.Body, err)
	}
	return list.Recordings
}

func (ct *clipTest) status(t *testing.T, who, method, target, body string, want int) {
	t.Helper()
	if w := ct.as(who, method, target, body); w.Code != want {
		t.Errorf("%s %s as %q: %d %s, want %d", method, target, who, w.Code, w.Body, want)
	}
}

func TestOnlyTheStreamerManagesARecording(t *testing.T) {
	ct := newManageTest(t)
	for _, method := range []string{http.MethodPatch, http.MethodDelete} {
		ct.status(t, "", method, recordingPath, `{"hidden":true}`, http.StatusUnauthorized)
		ct.status(t, "x", method, recordingPath, `{"hidden":true}`, http.StatusForbidden)
		// An admin sees hidden recordings, and leaves them to their streamer.
		ct.status(t, "admin", method, recordingPath, `{"hidden":true}`, http.StatusForbidden)
	}
	ct.status(t, "owner", http.MethodPatch, "/api/vods/alice.hang/20000101T000000Z", `{"hidden":true}`, http.StatusNotFound)
	for _, body := range []string{`{"title":"  "}`, `{"title":"a\nb"}`, `{"title":"` + strings.Repeat("a", 141) + `"}`, `{`} {
		ct.status(t, "owner", http.MethodPatch, recordingPath, body, http.StatusBadRequest)
	}
	if got := ct.listed(t, ""); len(got) != 1 || got[0].Hidden || got[0].Title != "" {
		t.Errorf("after the refusals: %+v", got)
	}
}

func TestRecorderStillWritingIsNotManaged(t *testing.T) {
	ct := newManageTest(t)
	clipRecording(ct.m, 4, 4, false, ct.now)
	for _, method := range []string{http.MethodPatch, http.MethodDelete} {
		ct.status(t, "owner", method, recordingPath, `{"hidden":true}`, http.StatusConflict)
	}
}

func TestRenamesARecording(t *testing.T) {
	ct := newManageTest(t)
	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"title":" Night one "}`, http.StatusNoContent)
	if got := ct.listed(t, ""); len(got) != 1 || got[0].Title != "Night one" {
		t.Errorf("renamed: %+v", got)
	}
}

func TestHidesARecording(t *testing.T) {
	ct := newManageTest(t)
	// A clip made before the recording is hidden.
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	ct.listed(t, "")
	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":true}`, http.StatusNoContent)

	for _, who := range []string{"", "x"} {
		if got := ct.listed(t, who); len(got) != 0 {
			t.Errorf("listed to %q: %+v", who, got)
		}
		for _, path := range []string{"/index.m3u8", "/source/index.m3u8", "/poster.jpg", "/source/000003.m4s"} {
			ct.status(t, who, http.MethodGet, recordingPath+path, "", http.StatusNotFound)
		}
		if w := ct.as(who, http.MethodGet, "/api/vods", ""); strings.Contains(w.Body.String(), rec) {
			t.Errorf("in the list of every stream: %s", w.Body)
		}
	}
	ct.status(t, "x", http.MethodPost, "/api/clips",
		`{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`, http.StatusNotFound)
	if public, err := ct.h.Public(context.Background(), "alice.hang", rec); err != nil || public != nil {
		t.Errorf("link preview: %+v, %v", public, err)
	}
	if got := ct.h.Duration(context.Background(), "alice.hang", rec); got != 0 {
		t.Errorf("clip room duration: %v", got)
	}

	for _, who := range []string{"owner", "admin"} {
		if got := ct.listed(t, who); len(got) != 1 || !got[0].Hidden {
			t.Errorf("listed to %q: %+v", who, got)
		}
		w := ct.as(who, http.MethodGet, recordingPath+"/source/index.m3u8", "")
		if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "private, no-store" {
			t.Errorf("%s plays: %d %q", who, w.Code, w.Header().Get("Cache-Control"))
		}
	}

	// The clip still plays, and so do the files it plays and no others of the recording.
	ct.status(t, "", http.MethodGet, "/api/clips/"+clip.ID+"/source/index.m3u8", "", http.StatusOK)
	for _, file := range []string{"/source/000001.m4s", "/source/init-aa.mp4", "/360p/000002.m4s"} {
		ct.status(t, "", http.MethodGet, recordingPath+file, "", http.StatusOK)
	}

	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":false}`, http.StatusNoContent)
	if got := ct.listed(t, ""); len(got) != 1 || got[0].Hidden {
		t.Errorf("shown again: %+v", got)
	}
	ct.status(t, "", http.MethodGet, recordingPath+"/index.m3u8", "", http.StatusOK)
}

// objects names what the recording still has in the bucket.
func (ct *clipTest) objects(t *testing.T) []string {
	t.Helper()
	folder := "rec/alice.hang/" + rec + "/"
	keys, err := ct.m.List(context.Background(), folder)
	if err != nil {
		t.Fatal(err)
	}
	for i := range keys {
		keys[i] = strings.TrimPrefix(keys[i], folder)
	}
	return keys
}

func TestDeletesARecordingAndKeepsItsClips(t *testing.T) {
	ct := newManageTest(t)
	ctx := context.Background()
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	ct.listed(t, "")
	ct.status(t, "owner", http.MethodDelete, recordingPath, "", http.StatusNoContent)

	// Only what the clip plays is left: two segments and the initialization of each rendition.
	want := []string{
		"360p/000001.m4s", "360p/000002.m4s", "360p/init-aa.mp4",
		"audio/000001.m4s", "audio/000002.m4s", "audio/init-aa.mp4",
		"source/000001.m4s", "source/000002.m4s", "source/init-aa.mp4",
	}
	if got := ct.objects(t); !slices.Equal(got, want) {
		t.Errorf("left %v", got)
	}
	// The recording is gone for everyone.
	for _, who := range []string{"", "owner", "admin"} {
		if got := ct.listed(t, who); len(got) != 0 {
			t.Errorf("listed to %q: %+v", who, got)
		}
		ct.status(t, who, http.MethodGet, recordingPath+"/index.m3u8", "", http.StatusNotFound)
		ct.status(t, who, http.MethodGet, recordingPath+"/source/index.m3u8", "", http.StatusNotFound)
	}
	ct.status(t, "owner", http.MethodDelete, recordingPath, "", http.StatusNotFound)
	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":false}`, http.StatusNotFound)

	// The clip still opens and plays.
	ct.now = ct.now.Add(2 * time.Hour)
	ct.status(t, "", http.MethodGet, "/api/clips/"+clip.ID, "", http.StatusOK)
	ct.status(t, "", http.MethodGet, "/api/clips/"+clip.ID+"/index.m3u8", "", http.StatusOK)
	ct.status(t, "", http.MethodGet, recordingPath+"/source/000002.m4s", "", http.StatusOK)
	ct.status(t, "", http.MethodGet, recordingPath+"/source/000003.m4s", "", http.StatusNotFound)

	// Once the clip is deleted too, the sweep removes the rest and is done with it.
	if w := ct.remove(clip.ID, "owner"); w.Code != http.StatusNoContent {
		t.Fatalf("delete the clip: %d %s", w.Code, w.Body)
	}
	for range 2 {
		if err := ct.c.Sweep(ctx, 10); err != nil {
			t.Fatal(err)
		}
	}
	if got := ct.objects(t); len(got) != 0 {
		t.Errorf("left %v", got)
	}
	var purged bool
	if err := ct.pool.QueryRow(ctx, "SELECT purged_at IS NOT NULL FROM recording_stats WHERE recording = $1", rec).Scan(&purged); err != nil || !purged {
		t.Errorf("purged = %v, %v", purged, err)
	}
}

func TestSweepFinishesADeletion(t *testing.T) {
	ct := newManageTest(t)
	// The purge of the request never ran, as when controld restarts during it.
	ct.h.spawn = func(func()) {}
	ct.status(t, "owner", http.MethodDelete, recordingPath, "", http.StatusNoContent)
	if len(ct.objects(t)) == 0 {
		t.Fatal("nothing left to sweep")
	}
	if err := ct.c.Sweep(context.Background(), 10); err != nil {
		t.Fatal(err)
	}
	if got := ct.objects(t); len(got) != 0 {
		t.Errorf("left %v", got)
	}
}
