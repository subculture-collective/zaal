package watchurl

import (
	"net/url"
	"testing"
)

const id = "20261205T211135.123456Z"

func TestPath(t *testing.T) {
	for _, tc := range []struct {
		q    url.Values
		want string
	}{
		{url.Values{"broadcast": {"alice.hang"}}, "/watch/alice"},
		{url.Values{"broadcast": {"alice.hang"}, "recording": {id}}, "/watch/alice/recordings/" + id},
		{url.Values{"broadcast": {"alice.hang"}, "recording": {id}, "t": {"45"}}, "/watch/alice/recordings/" + id + "?t=45"},
		{url.Values{"broadcast": {"alice.hang"}, "recording": {"../x"}}, "/watch/alice?recording=..%2Fx"},
		{url.Values{"broadcast": {"live.hang/transcode.hang"}}, "/?broadcast=live.hang%2Ftranscode.hang"},
		{url.Values{"broadcast": {"Alice.hang"}}, "/?broadcast=Alice.hang"},
	} {
		if got := Path(tc.q); got != tc.want {
			t.Errorf("Path(%v) = %q, want %q", tc.q, got, tc.want)
		}
		if tc.q.Get("broadcast") == "" {
			t.Errorf("Path changed its argument: %v", tc.q)
		}
	}
}

func TestQuery(t *testing.T) {
	const want = "broadcast=alice.hang&recording=" + id + "&t=45"
	for _, raw := range []string{
		"/?" + want,
		"/vod.html?" + want,
		"/watch/alice/recordings/" + id + "?t=45",
		"/watch/alice/recordings/" + id + "/?t=45&broadcast=mallory.hang&recording=other",
	} {
		u, err := url.Parse("https://zaal.example" + raw)
		if err != nil {
			t.Fatal(err)
		}
		q, ok := Query(u)
		if !ok || q.Encode() != want {
			t.Errorf("Query(%q) = %q, %v", raw, q.Encode(), ok)
		}
	}
	for _, path := range []string{
		"/watch", "/watch/Alice", "/watch/al", "/watch/alice.hang", "/watch//alice",
		"/watch/alice%2Frecordings%2F" + id, "/watch/%61lice", "/watch/alice/recordings/r1",
		"/watch/alice/recordings/" + id + "/more", "/clips/abc", "/browse",
	} {
		u, err := url.Parse("https://zaal.example" + path)
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := Query(u); ok {
			t.Errorf("accepted %q", path)
		}
	}
}
