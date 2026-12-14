package vod

import (
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestTitlesAClipWhenMakingIt(t *testing.T) {
	ct := newClipTest(t)
	clipRecording(ct.m, 4, 4, true, clipStart.Add(20*time.Second))
	body := func(title string) string {
		return `{"broadcast":"alice.hang","recording":"` + rec + `","start_ms":5500,"duration_ms":5000,"title":` + title + `}`
	}

	// The title is trimmed, and is the one a rename would give.
	clip := ct.create(t, body(`"  Big play \t"`))
	if clip.Title != "Big play" || ct.fetch(t, clip.ID, "creator").Title != "Big play" {
		t.Errorf("title = %q, then %q", clip.Title, ct.fetch(t, clip.ID, "creator").Title)
	}
	if got := ct.create(t, body(`"`+strings.Repeat("é", maxTitle)+`"`)); utf8Len(got.Title) != maxTitle {
		t.Errorf("a title of %d characters came back as %d", maxTitle, utf8Len(got.Title))
	}
	// No title, or a blank one, makes an untitled clip. (The rate limit lets 5
	// clips through at once, then one every 20 s.)
	ct.now = ct.now.Add(time.Minute)
	for _, title := range []string{`""`, `"   "`, `null`} {
		if got := ct.create(t, body(title)); got.Title != "" {
			t.Errorf("title %s made %q", title, got.Title)
		}
	}
	if got := ct.create(t, `{"broadcast":"alice.hang","recording":"`+rec+`","start_ms":5500,"duration_ms":5000}`); got.Title != "" {
		t.Errorf("no title made %q", got.Title)
	}
	ct.now = ct.now.Add(time.Minute)
	// It may be renamed afterwards, as ever.
	if w := ct.patch(clip.ID, "creator", `{"title":"Better"}`); w.Code != http.StatusOK {
		t.Errorf("rename: %d %s", w.Code, w.Body)
	}

	// The refusals are the rename's, and a refused clip is not made.
	var rows int
	count := func() int {
		if err := ct.pool.QueryRow(t.Context(), "SELECT count(*) FROM clips").Scan(&rows); err != nil {
			t.Fatal(err)
		}
		return rows
	}
	before := count()
	for name, title := range map[string]string{
		"too long":          `"` + strings.Repeat("é", maxTitle+1) + `"`,
		"control character": `"a\nb"`,
		"not a string":      `7`,
	} {
		if w := ct.do(http.MethodPost, "/api/clips", body(title)); w.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, w.Code, w.Body)
		}
	}
	if count() != before {
		t.Errorf("a refused title made a clip")
	}
	// A refused title costs no turn of the rate limit.
	if w := ct.do(http.MethodPost, "/api/clips", body(`"ok"`)); w.Code != http.StatusCreated {
		t.Errorf("after refusals: %d %s", w.Code, w.Body)
	}
}

func utf8Len(s string) int { return len([]rune(s)) }

func TestClipsAMinuteOfALiveStream(t *testing.T) {
	ct := newClipTest(t)
	// 80 s recorded and the newest segment just now: the last 60 s are there.
	ct.now = clipStart.Add(81 * time.Second)
	clipRecording(ct.m, 20, 10, false, ct.now.Add(-time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","duration_ms":60000,"title":"A minute"}`)
	if clip.DurationMS != 60000 || !clip.StartedAt.Equal(clipStart.Add(20*time.Second)) || clip.Title != "A minute" {
		t.Errorf("clip = %+v", clip)
	}
	if w := ct.do(http.MethodPost, "/api/clips", `{"broadcast":"alice.hang","duration_ms":60001}`); w.Code != http.StatusBadRequest {
		t.Errorf("60.001 s: %d", w.Code)
	}
}

func TestAShortLiveStreamMakesAShorterClip(t *testing.T) {
	ct := newClipTest(t)
	// Only 40 s are recorded: a clip of 60 s is what there is, from the start.
	ct.now = clipStart.Add(41 * time.Second)
	clipRecording(ct.m, 10, 5, false, ct.now.Add(-time.Second))
	clip := ct.create(t, `{"broadcast":"alice.hang","duration_ms":60000}`)
	if clip.DurationMS < 35000 || clip.DurationMS > 40000 || !clip.StartedAt.Equal(clipStart) {
		t.Errorf("clip = %+v", clip)
	}
}
