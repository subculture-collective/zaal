package chat

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

// Use only in the isolated gateway fixture, before sending any commands.
func (s *Service) UseFixtureClient(client *http.Client) { s.apiClient = client }

func TestAPIAddress(t *testing.T) {
	for _, addr := range []string{"127.0.0.1", "10.0.0.1", "169.254.169.254", "[::1]"} {
		v := apiValue{"score", "http://" + addr, 300, 128, "score"}
		if !v.valid() {
			t.Fatal("unexpected invalid fixture")
		}
		req, _ := http.NewRequestWithContext(context.Background(), "GET", v.URL, nil)
		if res, err := newAPIClient().Do(req); err == nil {
			res.Body.Close()
			t.Fatal("connected to", addr)
		}
	}
}

func TestAPISettings(t *testing.T) {
	v := apiValue{"score", "https://example.org/score", 500, 128, "score"}
	c := commands{Prefix: "!", Lines: "score $(api:score)", API: []apiValue{v}}
	if _, err := c.parse(); err != nil {
		t.Fatal(err)
	}
	for _, url := range []string{"http://user@example.org", "https://example.org/$(query)", "https://example.org/?key=x", "file:///tmp/test"} {
		c.API[0].URL = url
		if _, err := c.parse(); err == nil {
			t.Fatal("accepted invalid URL")
		}
	}
	c.API[0] = v
	for _, line := range []string{"score $(api:missing)", "score $(api:score) $(api:score)"} {
		c.Lines = line
		if _, err := c.parse(); err == nil {
			t.Fatal("accepted invalid template")
		}
	}
}

type apiResponse string

func (body apiResponse) RoundTrip(*http.Request) (*http.Response, error) {
	return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
}

func TestAPIResponseLimit(t *testing.T) {
	const body = `{"score":12}`
	v := apiValue{"score", "https://example.org/", 500, len(body), "score"}
	for input, want := range map[string]string{body: "12", body + " ": "", `{"other":1}`: "", `{"score":{}}`: "", `{"score":1`: ""} {
		if got := v.fetch(t.Context(), &http.Client{Transport: apiResponse(input)}); got != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}
