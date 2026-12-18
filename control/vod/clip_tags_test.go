package vod

import (
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestClipTags(t *testing.T) {
	ct := newClipTest(t)
	ct.ownerOf(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	path := "/api/clips/" + clip.ID + "/tags"
	request := func(cookie, method, url, body string, status int) string {
		t.Helper()
		r := httptest.NewRequest(method, url, strings.NewReader(body))
		r.Header.Set("Cookie", cookie)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		ct.mux.ServeHTTP(w, r)
		if w.Code != status {
			t.Fatalf("%s %s: %d %s, want %d", method, url, w.Code, w.Body, status)
		}
		return w.Body.String()
	}
	add := func(user, name string, status int) {
		t.Helper()
		request(user, "POST", path, `{"name":"`+name+`"}`, status)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := ct.pool.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	add("", "Drama", 401)
	add("other", "Drama", 403)
	add("self", "Big Win", 200)
	add("owner", "Drama", 200)
	exec("INSERT INTO channel_moderators(channel_id,user_id) VALUES ($1,$2)", ct.owner, ct.other)
	add("other", "Review", 200)
	request("other", "DELETE", path+"/review", "", 200)
	exec("DELETE FROM channel_moderators")
	request("other", "DELETE", path+"/drama", "", 403)
	for _, name := range []string{"Review", "Fun", "Chess", "big-win"} {
		add("self", name, 200)
	}
	add("owner", "Extra", 409)
	const url = "/api/tags/"
	request("owner", "PATCH", url+"fun", `{"block":true}`, 403)
	exec("UPDATE users SET role='admin' WHERE id=$1", ct.owner)
	request("owner", "PATCH", url+"fun", `{"name":"Funny","parent":"chess"}`, 204)
	request("owner", "PATCH", url+"chess", `{"parent":"fun"}`, 400)
	got := request("", "GET", url+"fun", "", 200)
	for _, part := range []string{clip.ID, `"name":"Funny"`, `"parent":"chess"`} {
		if !strings.Contains(got, part) {
			t.Fatal(got)
		}
	}
	// Merging into an existing tag collapses duplicates. A clip with only
	// the source tag should also be discoverable under the destination.
	other := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	request("self", "POST", "/api/clips/"+other.ID+"/tags", `{"name":"Big Win"}`, 200)
	request("owner", "PATCH", url+"big-win", `{"merge_into":"fun"}`, 204)
	if got := request("", "GET", url+"fun", "", 200); !strings.Contains(got, other.ID) {
		t.Fatal(got)
	}
	request("owner", "PATCH", url+"drama", `{"block":true}`, 204)
	add("self", "DRAMA", 409)
	request("", "GET", url+"drama", "", 404)
	got = request("", "GET", path, "", 200)
	if strings.Count(got, `"slug"`) != 3 || strings.Contains(got, "big-win") || strings.Contains(got, "drama") {
		t.Fatal(got)
	}
	// Suggestions are read-only, editor-only, and exclude blocked, attached
	// and duplicate tags even when their spelling differs.
	exec("UPDATE clips SET title='Drama SAVE save Play Goal Replay', category='Board Games' WHERE id=$1", other.ID)
	otherPath := "/api/clips/" + other.ID + "/tags"
	got = request("self", "GET", otherPath, "", 200)
	if strings.Count(got, `"slug"`) != 6 || !strings.Contains(got, `"slug":"board-games"`) ||
		!strings.Contains(got, `"slug":"chess"`) || strings.Count(got, `"slug":"save"`) != 1 || strings.Contains(got, "drama") {
		t.Fatal(got)
	}
	if got = request("other", "GET", otherPath, "", 200); strings.Contains(got, "suggestions") || strings.Count(got, `"slug"`) != 1 {
		t.Fatal(got)
	}
	exec("UPDATE clips SET hidden_at=now()")
	if got := request("", "GET", url+"fun", "", 200); strings.Contains(got, clip.ID) {
		t.Fatal(got)
	}
}
