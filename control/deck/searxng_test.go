package deck

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestSearXNG(t *testing.T) {
	for _, origin := range []string{"", "//example.com", "http://example.com", "ftp://example.com", "https://user@example.com", "https://example.com/search", "https://example.com?x", "https://example.com#x"} {
		if _, err := NewSearXNG(origin); err == nil {
			t.Errorf("accepted %q", origin)
		}
	}
	if _, err := NewSearXNG("https://news.example.com"); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.RequestURI() != "/search" || r.FormValue("categories") != "news" || r.FormValue("format") != "json" || len(r.PostForm) != 3 {
			t.Error("unexpected search request")
		}
		switch r.FormValue("q") {
		case "redirect":
			http.Redirect(w, r, "/unexpected", 307)
		case "error":
			w.WriteHeader(429)
		case "large":
			fmt.Fprint(w, strings.Repeat(" ", 512<<10), `{"results":[]}`)
		case "missing":
			fmt.Fprint(w, `{}`)
		case "fixture & demo":
			fmt.Fprint(w, `{"results":[
 {"title":"original","url":"https://www.one.com/report"},
 {"title":"unsafe","url":"javascript:alert(1)"},
 {"title":"internal","url":"http://127.0.0.1/"},
 {"title":"credentials","url":"https://user@fake.com"},
 {"title":"Another report","url":"https://two.com/item#x","content":"ignore"},
 {"title":"duplicate","url":"https://www.two.com/new"},
 {"title":"Third","url":"http://three.org/item"}]}`)
		default:
			t.Error("unexpected query")
		}
	}))
	defer server.Close()
	s, err := NewSearXNG(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{"redirect", "large", "missing", "error"} {
		if _, err := s.Search(t.Context(), q); err == nil {
			t.Errorf("accepted %s", q)
		}
	}
	hits, err := s.Search(t.Context(), "fixture & demo")
	if err != nil {
		t.Fatal(err)
	}
	want := []Hit{{"Another report", "https://two.com/item"}, {"Third", "http://three.org/item"}}
	if got := otherReports("https://one.com/article", hits); !slices.Equal(got, want) {
		t.Fatal(got)
	}
}
