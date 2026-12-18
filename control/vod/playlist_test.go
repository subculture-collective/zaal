package vod

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestPlaylists(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	const base = "/api/playlists"
	const create = `{"title":"Highlights","visibility":"private"}`
	ct.requestAs(t, "", "POST", base, create, 401)
	var list userPlaylist
	decode := func(body string) userPlaylist {
		var p userPlaylist
		if err := json.Unmarshal([]byte(body), &p); err != nil {
			t.Fatal(err)
		}
		return p
	}
	list = decode(ct.requestAs(t, "self", "POST", base, create, 200))
	path := base + "/" + list.ID
	ct.requestAs(t, "other", "GET", path, "", 404)
	ct.requestAs(t, "other", "PATCH", path, create, 404)
	ct.requestAs(t, "self", "PATCH", path, `{"title":"Rewind","visibility":"unlisted"}`, 200)
	if got := ct.requestAs(t, "", "GET", base, "", 200); strings.Contains(got, list.ID) {
		t.Fatal(got)
	}
	if got := decode(ct.requestAs(t, "", "GET", path, "", 200)); got.Title != "Rewind" || got.Owner {
		t.Fatal(got)
	}
	ct.requestAs(t, "self", "PATCH", path, `{"title":"Rewind","visibility":"public"}`, 200)
	if got := ct.requestAs(t, "", "GET", base, "", 200); !strings.Contains(got, list.ID) {
		t.Fatal(got)
	}
	items := path + "/items"
	add := `{"clip_id":"` + clip.ID + `"}`
	ct.requestAs(t, "other", "POST", items, add, 404)
	ct.requestAs(t, "self", "POST", items, add, 200)
	moment := `{"broadcast":"alice.hang","recording":"` + rec + `","start_ms":1000,"end_ms":5000}`
	for _, end := range []string{"999", "17000"} {
		ct.requestAs(t, "self", "POST", items, strings.Replace(moment, "5000", end, 1), 400)
	}
	ct.requestAs(t, "self", "POST", items, moment, 200)
	read := func() []playlistItem { return decode(ct.requestAs(t, "", "GET", path, "", 200)).Items }
	first := fmt.Sprintf("%s/%d", items, read()[0].ID)
	ct.requestAs(t, "self", "PATCH", first, `{"direction":"down"}`, 200)
	if got := read(); len(got) != 2 || got[0].Start != 1000 || got[0].End != 5000 || got[1].ClipID != clip.ID {
		t.Fatal(got)
	}
	ct.requestAs(t, "self", "DELETE", first, "", 200)
	if got := read(); len(got) != 1 {
		t.Fatal(got)
	}
	if _, err := ct.pool.Exec(t.Context(), `INSERT INTO playlist_items(playlist_id,position,clip_id) SELECT $1,n,$2 FROM generate_series(2,500) n`, list.ID, clip.ID); err != nil {
		t.Fatal(err)
	}
	ct.requestAs(t, "self", "POST", items, add, 409)
	if _, err := ct.pool.Exec(t.Context(), "UPDATE clips SET hidden_at=now()"); err != nil {
		t.Fatal(err)
	}
	if got := read(); len(got) != 1 {
		t.Fatal(len(got))
	}
	ct.requestAs(t, "self", "POST", items, add, 404)
	if _, err := ct.pool.Exec(t.Context(), "UPDATE clips SET hidden_at=NULL"); err != nil {
		t.Fatal(err)
	}
	ct.requestAs(t, "self", "DELETE", "/api/clips/"+clip.ID, "", 204)
	if got := read(); len(got) != 1 {
		t.Fatal(len(got))
	}
	ct.requestAs(t, "self", "POST", items, moment, 200)
	ct.requestAs(t, "other", "DELETE", path, "", 404)
	ct.requestAs(t, "self", "DELETE", path, "", 200)
	ct.requestAs(t, "self", "GET", path, "", 404)
}
