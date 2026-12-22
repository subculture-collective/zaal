package history

import (
	"encoding/csv"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
)

// download asks for a CSV as u and returns its status, filename header and rows.
func (ht *historyTest) download(u *auth.User, path string) (int, string, [][]string) {
	ht.t.Helper()
	mux := http.NewServeMux()
	ht.r.Routes(mux, func(*http.Request) (*auth.User, error) { return u, nil })
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
	if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
		ht.t.Fatalf("%s: cache %q", path, got)
	}
	if w.Code != http.StatusOK {
		return w.Code, "", nil
	}
	if got := w.Header().Get("Content-Type"); got != "text/csv; charset=utf-8" {
		ht.t.Fatalf("%s: type %q", path, got)
	}
	rows, err := csv.NewReader(w.Body).ReadAll()
	if err != nil {
		ht.t.Fatal(err)
	}
	return w.Code, w.Header().Get("Content-Disposition"), rows
}

func TestExportsAsCSV(t *testing.T) {
	ht := newHistoryTest(t)
	alice := &auth.User{Name: "Alice", Role: auth.Streamer}
	// Two streams on one day, the second still being counted, and one a week on.
	ht.stored(1, "alice.hang", 0, 2*time.Minute)
	ht.minute(1, 0, 2, 7, 1, 0)
	ht.minute(1, 1, 5, nil, 0, 2)
	ht.stored(2, "alice.hang", time.Hour, time.Minute)
	ht.minute(2, 60, 8, nil, nil, nil)
	ht.stored(3, "alice.hang", 7*24*time.Hour, 0)

	day := start.UTC().Truncate(24 * time.Hour)
	query := "/api/channel/trends.csv?from=" + day.Format(time.RFC3339) +
		"&to=" + day.AddDate(0, 0, 8).Format(time.RFC3339)
	code, name, rows := ht.download(alice, query+"&group=day")
	if code != 200 || len(rows) != 9 {
		t.Fatal(code, rows)
	}
	want := `attachment; filename="zaal-trends-by-day-` + day.Format(time.DateOnly) + "-to-" +
		day.AddDate(0, 0, 7).Format(time.DateOnly) + `.csv"`
	if name != want {
		t.Fatalf("filename %q, want %q", name, want)
	}
	if header := []string{"Period start (UTC)", "Period end (UTC)", "Streams", "Average viewers",
		"Peak viewers", "Follows", "Time streamed (seconds)", "Chat messages"}; !reflect.DeepEqual(rows[0], header) {
		t.Fatal(rows[0])
	}
	// Two minutes sampled of one stream and one of the other: (2+5+8)/3 viewers.
	if got := rows[1][2:]; !reflect.DeepEqual(got, []string{"2", "5.00", "8", "1", "180", "7"}) {
		t.Fatal(got)
	}
	// A day off the air, and a stream nothing is known about.
	if got := rows[2][2:]; !reflect.DeepEqual(got, []string{"0", "", "", "0", "0", "0"}) {
		t.Fatal(got)
	}
	if got := rows[8][2:]; !reflect.DeepEqual(got, []string{"1", "", "", "", "", ""}) {
		t.Fatal(got)
	}
	if rows[1][0] != day.Format(time.RFC3339) || rows[1][1] != rows[2][0] {
		t.Fatal(rows[1], rows[2])
	}

	code, name, rows = ht.download(alice, "/api/channel/streams/1/minutes.csv")
	if code != 200 || name != `attachment; filename="zaal-stream-`+start.UTC().Format("2006-01-02-1504")+`-minutes.csv"` {
		t.Fatal(code, name)
	}
	if want := [][]string{
		{"Minute (UTC)", "Viewers", "Chat messages", "Follows", "Clips"},
		{utc(start), "2", "7", "1", "0"},
		{utc(start.Add(time.Minute)), "5", "", "0", "2"},
	}; !reflect.DeepEqual(rows, want) {
		t.Fatal(rows)
	}

	bob := &auth.User{Name: "Bob", Role: auth.Streamer}
	admin := &auth.User{Name: "Root", Role: auth.Admin}
	for _, c := range []struct {
		u    *auth.User
		path string
		code int
	}{
		{nil, query + "&group=day", 401},
		{bob, query + "&group=day&broadcast=alice.hang", 403},
		{bob, "/api/channel/streams/1/minutes.csv", 404},
		{bob, "/api/channel/streams/1/minutes.csv?broadcast=alice.hang", 403},
		{admin, "/api/channel/streams/1/minutes.csv?broadcast=alice.hang", 200},
		{alice, "/api/channel/streams/nope/minutes.csv", 404},
		{alice, "/api/channel/trends.csv?group=day", 400},
		{alice, query + "&group=hour", 400},
		{alice, query + "&group=day&tz=Local", 400},
		{alice, query + "&group=day&tz=Nowhere/Else", 400},
	} {
		if code, _, _ := ht.download(c.u, c.path); code != c.code {
			t.Errorf("%s: %d, want %d", c.path, code, c.code)
		}
	}
}

func TestPeriodsFollowTheReadersClock(t *testing.T) {
	paris, err := time.LoadLocation("Europe/Paris")
	if err != nil {
		t.Fatal(err)
	}
	at := func(month time.Month, day int) time.Time { return time.Date(2026, month, day, 0, 0, 0, 0, paris) }
	for _, c := range []struct {
		group     string
		from, end time.Time
	}{
		// The day the clocks go forward is 23 hours long.
		{"day", at(3, 29), at(3, 30)},
		// A week runs to Monday, and a month to the first of the next.
		{"week", at(3, 25), at(3, 30)},
		{"week", at(3, 30), at(4, 6)},
		{"month", at(1, 31), at(2, 1)},
	} {
		if got := periodEnd(c.from, c.group); !got.Equal(c.end) {
			t.Errorf("%s from %v: %v, want %v", c.group, c.from, got, c.end)
		}
	}
}
