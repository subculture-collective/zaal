package vod

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// remove sends a delete as the creator, the channel's streamer ("owner"), the
// other user, or signed out.
func (ct *clipTest) remove(id, who string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodDelete, "/api/clips/"+id, nil)
	if who != "" {
		req.Header.Set("Cookie", "__Host-session="+map[string]string{"creator": "x", "other": "other", "owner": "owner"}[who])
	}
	w := httptest.NewRecorder()
	ct.mux.ServeHTTP(w, req)
	return w
}

// ownerOf signs up the streamer of alice.hang, as the cookie "owner".
func (ct *clipTest) ownerOf(t *testing.T) {
	t.Helper()
	err := ct.pool.QueryRow(context.Background(), "INSERT INTO users (email, name, password_hash, role) VALUES ('alice@example.com', 'Alice', 'x', 'streamer') RETURNING id").Scan(&ct.owner)
	if err != nil {
		t.Fatal(err)
	}
}

func TestDeletesAClip(t *testing.T) {
	ct := newClipTest(t)
	ct.ownerOf(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	ctx := context.Background()
	body := `{"broadcast":"alice.hang","recording":"` + rec + `","start_ms":0,"duration_ms":5000}`
	mine := ct.create(t, body)
	theirs := ct.create(t, body)

	// Only the creator and the channel's streamer are offered the delete.
	for who, want := range map[string]bool{"creator": true, "owner": true, "other": false} {
		if got := ct.fetch(t, mine.ID, who).CanDelete; got != want {
			t.Errorf("%s: can_delete = %v, want %v", who, got, want)
		}
	}

	for _, c := range []struct {
		name, id, who string
		status        int
	}{
		{"signed out", mine.ID, "", http.StatusUnauthorized},
		{"another viewer", mine.ID, "other", http.StatusForbidden},
		{"no such clip", "aaaaaaaaaaaa", "creator", http.StatusNotFound},
		{"bad id", "x", "creator", http.StatusNotFound},
	} {
		if w := ct.remove(c.id, c.who); w.Code != c.status {
			t.Errorf("%s: %d %s, want %d", c.name, w.Code, w.Body, c.status)
		}
	}
	// Nothing was deleted by the refusals.
	if w := ct.do(http.MethodGet, "/api/clips/"+mine.ID, ""); w.Code != http.StatusOK {
		t.Fatalf("after the refusals: %d %s", w.Code, w.Body)
	}

	// The creator deletes theirs; the streamer deletes the creator's other one.
	if w := ct.remove(mine.ID, "creator"); w.Code != http.StatusNoContent || w.Body.Len() != 0 {
		t.Fatalf("creator: %d %s", w.Code, w.Body)
	}
	if w := ct.remove(theirs.ID, "owner"); w.Code != http.StatusNoContent {
		t.Fatalf("streamer: %d %s", w.Code, w.Body)
	}

	// Both are gone: the page, its playlists, the list, a rename and a second delete say so.
	for _, id := range []string{mine.ID, theirs.ID} {
		for _, path := range []string{"/api/clips/" + id, "/api/clips/" + id + "/index.m3u8", "/api/clips/" + id + "/source/index.m3u8"} {
			w := ct.do(http.MethodGet, path, "")
			if w.Code != http.StatusGone || !strings.Contains(w.Body.String(), "was deleted") {
				t.Errorf("%s: %d %s", path, w.Code, w.Body)
			}
		}
		if w := ct.patch(id, "creator", `{"title":"x"}`); w.Code != http.StatusGone {
			t.Errorf("rename: %d %s", w.Code, w.Body)
		}
		if w := ct.remove(id, "creator"); w.Code != http.StatusGone {
			t.Errorf("delete again: %d %s", w.Code, w.Body)
		}
	}
	w := ct.do(http.MethodGet, "/api/clips?channel=alice.hang", "")
	var list clipList
	if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil || len(list.Clips) != 0 {
		t.Errorf("list after the deletes: %s %v", w.Body, err)
	}
	// The recording's own files stay: the clip owned no media.
	if len(ct.m.objects) == 0 {
		t.Error("the recording was deleted too")
	}

	// A deleted clip's row goes with the other gone ones, 30 days later.
	var gone int
	if err := ct.pool.QueryRow(ctx, "SELECT count(*) FROM clips WHERE gone_at IS NOT NULL AND deleted_at = gone_at").Scan(&gone); err != nil || gone != 2 {
		t.Errorf("gone rows: %d %v", gone, err)
	}
	ct.now = ct.now.Add(goneKept + time.Hour)
	if err := ct.c.Sweep(ctx, 10); err != nil {
		t.Fatal(err)
	}
	if w := ct.do(http.MethodGet, "/api/clips/"+mine.ID, ""); w.Code != http.StatusNotFound {
		t.Errorf("after the sweep: %d %s", w.Code, w.Body)
	}
}

// A clip that reports hid is missing to the streamer, who may not open it, so
// they cannot delete it; its creator can.
func TestDeletesAHiddenClip(t *testing.T) {
	ct := newClipTest(t)
	ct.ownerOf(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	if _, err := ct.pool.Exec(context.Background(), "UPDATE clips SET hidden_at = now() WHERE id = $1", clip.ID); err != nil {
		t.Fatal(err)
	}
	if w := ct.remove(clip.ID, "owner"); w.Code != http.StatusNotFound {
		t.Errorf("streamer: %d %s", w.Code, w.Body)
	}
	if w := ct.remove(clip.ID, "creator"); w.Code != http.StatusNoContent {
		t.Errorf("creator: %d %s", w.Code, w.Body)
	}
}
