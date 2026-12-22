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

func TestListsClips(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	ctx := context.Background()
	a := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	if _, err := ct.pool.Exec(ctx, "UPDATE clips SET id = 'aaaaaaaaaaaa' WHERE id = $1", a.ID); err != nil {
		t.Fatal(err)
	}
	a.ID = "aaaaaaaaaaaa"
	// Copies under other IDs, channels, categories and ages. Their IDs start
	// with the letter the lists below name them by.
	copyClip := func(id, broadcast, category string, views int, age time.Duration) {
		t.Helper()
		var cat *string
		if category != "" {
			cat = &category
		}
		if _, err := ct.pool.Exec(ctx, `INSERT INTO clips (id, user_id, broadcast, recording, started_at, duration_ms, renditions, created_at, views, category)
			SELECT $1, user_id, $2, recording, started_at, duration_ms, renditions, $3, $4, $5 FROM clips WHERE id = $6`,
			id, broadcast, ct.now.Add(-age), views, cat, a.ID); err != nil {
			t.Fatal(err)
		}
	}
	// a: alice, chess, 5 views, 2 hours old.
	if _, err := ct.pool.Exec(ctx, "UPDATE clips SET created_at = $1, views = 5, category = 'chess' WHERE id = $2", ct.now.Add(-2*time.Hour), a.ID); err != nil {
		t.Fatal(err)
	}
	copyClip("bbbbbbbbbbbb", "alice.hang", "chess", 50, 3*24*time.Hour)
	copyClip("cccccccccccc", "bob.hang", "chess", 9, 10*24*time.Hour)
	copyClip("dddddddddddd", "bob.hang", "", 100, 40*24*time.Hour)
	// Hidden by a report, and gone with its recording: never listed.
	copyClip("eeeeeeeeeeee", "bob.hang", "chess", 1000, time.Hour)
	copyClip("ffffffffffff", "bob.hang", "chess", 2000, time.Hour)
	if _, err := ct.pool.Exec(ctx, "UPDATE clips SET hidden_at = $1 WHERE id = 'eeeeeeeeeeee'", ct.now); err != nil {
		t.Fatal(err)
	}
	if _, err := ct.pool.Exec(ctx, "UPDATE clips SET gone_at = $1 WHERE id = 'ffffffffffff'", ct.now); err != nil {
		t.Fatal(err)
	}

	list := func(query string) []string {
		t.Helper()
		w := ct.do(http.MethodGet, "/api/clips"+query, "")
		if w.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", query, w.Code, w.Body)
		}
		var got clipList
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		ids := []string{}
		for _, c := range got.Clips {
			if c.Poster != "/api/clips/"+c.ID+"/poster.jpg" {
				t.Errorf("poster = %q", c.Poster)
			}
			ids = append(ids, c.ID[:1])
		}
		return ids
	}
	// Votes, not views or favourites, determine Top. Newer a outranks b on Hot.
	for _, v := range []struct{ id, user string }{
		{"aaaaaaaaaaaa", ct.user}, {"bbbbbbbbbbbb", ct.user}, {"bbbbbbbbbbbb", ct.other}, {"cccccccccccc", ct.user},
	} {
		if _, err := ct.pool.Exec(ctx, "INSERT INTO clip_reactions VALUES($1,$2,'vote',$3)", v.id, v.user, ct.now); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := ct.pool.Exec(ctx, `INSERT INTO tags(slug,name) VALUES('win','Win');
 INSERT INTO clip_tags SELECT id,'win' FROM clips WHERE id<>'bbbbbbbbbbbb';
 INSERT INTO clip_reactions SELECT id,user_id,'favourite',created_at FROM clips WHERE id='dddddddddddd'`); err != nil {
		t.Fatal(err)
	}
	first := "a"
	cases := []struct {
		query string
		want  []string
	}{
		{"", []string{first, "b", "c", "d"}},
		{"?channel=alice.hang", []string{first, "b"}},
		{"?channel=bob.hang&sort=top", []string{"c", "d"}},
		{"?sort=top&window=24h", []string{"a"}},
		{"?sort=top&window=30d", []string{"b", "a", "c"}},
		{"?sort=hot&tag=win", []string{"a", "c", "d"}},
		{"?sort=new&tag=win&channel=alice.hang", []string{"a"}},
		{"?channel=bob.hang&channel=alice.hang", []string{first, "b", "c", "d"}},
		{"?channel=bob.hang&channel=carol.hang", []string{"c", "d"}},
		{"?channel=&channel=alice.hang", []string{first, "b"}},
		{"?channel=", []string{first, "b", "c", "d"}},
		{"?category=chess&sort=top", []string{"b", first, "c"}},
		{"?category=CHESS&sort=top", []string{"b", first, "c"}},
		{"?category=nothing", []string{}},
		{"?window=24h", []string{first}},
		{"?window=7d&sort=top", []string{"b", first}},
		{"?window=30d", []string{first, "b", "c"}},
		{"?category=chess&limit=2", []string{first, "b"}},
		{"?category=chess&limit=2&offset=2", []string{"c"}},
		{"?channel=alice.hang&category=chess&window=7d&sort=top", []string{"b", first}},
		{"?sort=views", []string{"d", "b", "c", "a"}},
		{"?sort=views&channel=alice.hang&window=7d", []string{"b", "a"}},
	}
	for _, tc := range cases {
		if got := list(tc.query); strings.Join(got, ",") != strings.Join(tc.want, ",") {
			t.Errorf("%s: got %v, want %v", tc.query, got, tc.want)
		}
	}
	tooMany := "?channel=a.hang" + strings.Repeat("&channel=a.hang", maxClipChannels)
	for _, query := range []string{"?cursor=bad", "?window=1y", "?sort=best", "?channel=A..b", "?channel=a.hang&channel=A..b", tooMany, "?limit=0", "?limit=101", "?offset=-1", "?limit=x"} {
		if w := ct.do(http.MethodGet, "/api/clips"+query, ""); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", query, w.Code)
		}
	}

	for sort, want := range map[string]string{"new": "abcd", "top": "bacd", "hot": "abcd"} {
		cursor, got := "", ""
		for page := 0; page < 6; page++ {
			query := "/api/clips?sort=" + sort + "&limit=1" + cursor
			w := ct.do("GET", query, "")
			var result clipList
			if json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Clips) != 1 {
				t.Fatalf("%s: %s", query, w.Body)
			}
			got += result.Clips[0].ID[:1]
			if result.Next == "" {
				break
			}
			cursor = "&cursor=" + result.Next
			if page == 0 {
				copyClip("gggggggggggg", "alice.hang", "", 100, -time.Second)
				ct.now = ct.now.Add(24 * time.Hour)
			}
		}
		if got != want {
			t.Errorf("%s: got %s want %s", sort, got, want)
		}
		if _, err := ct.pool.Exec(ctx, "DELETE FROM clips WHERE id='gggggggggggg'"); err != nil {
			t.Fatal(err)
		}
		ct.now = ct.now.Add(-24 * time.Hour)
	}
}

func TestListsTheViewersOwnClips(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	mine := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	theirs := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":0,"duration_ms":5000}`)
	if _, err := ct.pool.Exec(context.Background(), "UPDATE clips SET user_id = $1 WHERE id = $2", ct.other, theirs.ID); err != nil {
		t.Fatal(err)
	}
	var got clipList
	w := ct.do(http.MethodGet, "/api/clips?mine=1", "")
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Clips) != 1 || got.Clips[0].ID != mine.ID {
		t.Errorf("mine = %v, want only %s", got.Clips, mine.ID)
	}
	w = httptest.NewRecorder()
	ct.mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/clips?mine=1", nil))
	if w.Code != http.StatusUnauthorized {
		t.Errorf("signed out: %d", w.Code)
	}
}
