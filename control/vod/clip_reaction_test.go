package vod

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func (ct *clipTest) requestAs(t *testing.T, cookie, method, path, body string, want int) string {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Cookie", cookie)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	ct.mux.ServeHTTP(w, req)
	if w.Code != want {
		t.Fatalf("%s %s: got %d %s, want %d", method, path, w.Code, w.Body, want)
	}
	return w.Body.String()
}

func TestClipReactions(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	path := "/api/clips/" + clip.ID
	const list = "/api/clips?favourites=1"
	ct.requestAs(t, "", "GET", list, "", 401)
	for _, kind := range []string{"/vote", "/favourite"} {
		ct.requestAs(t, "", "PUT", path+kind, "", 401)
		for range 2 {
			ct.requestAs(t, "self", "PUT", path+kind, "", 200)
		}
	}
	if got := ct.requestAs(t, "other", "GET", path, "", 200); !strings.Contains(got, `"votes":1`) || strings.Contains(got, `"voted":true`) {
		t.Fatal(got)
	}
	check := func(cookie string, want bool) {
		t.Helper()
		if got := ct.requestAs(t, cookie, "GET", list, "", 200); strings.Contains(got, clip.ID) != want {
			t.Fatal(got)
		}
	}
	check("other", false)
	check("self", true)
	for _, kind := range []string{"/vote", "/favourite"} {
		ct.requestAs(t, "self", "DELETE", path+kind, "", 200)
	}
	check("self", false)
	ct.requestAs(t, "other", "PUT", path+"/favourite", "", 200)
	if _, err := ct.pool.Exec(t.Context(), "UPDATE clips SET hidden_at=now() WHERE id=$1", clip.ID); err != nil {
		t.Fatal(err)
	}
	check("other", false)
	for _, kind := range []string{"/vote", "/favourite"} {
		ct.requestAs(t, "self", "PUT", path+kind, "", 404)
	}
}
