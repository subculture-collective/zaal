package deck

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/net/publicsuffix"

	"github.com/subculture-collective/zaal/control/preview"
)

type Hit struct {
	Title string `json:"title"`
	URL   string `json:"url"`
}

type Searcher interface {
	Search(context.Context, string) ([]Hit, error)
}

type searxng struct {
	endpoint string
	client   *http.Client
}

// NewSearXNG trusts only the operator's origin. Never follow a redirect
// with the title or use a submitted link as the destination.
func NewSearXNG(origin string) (Searcher, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" || u.User != nil || (u.Path != "" && u.Path != "/") || strings.ContainsAny(origin, "?#") {
		return nil, errors.New("invalid SearXNG origin")
	}
	localHTTP := u.Scheme == "http" && net.ParseIP(u.Hostname()).IsLoopback()
	if u.Scheme != "https" && !localHTTP {
		return nil, errors.New("expected HTTPS origin or loopback HTTP")
	}
	return &searxng{u.JoinPath("search").String(), &http.Client{
		Timeout:       5 * time.Second,
		Transport:     &http.Transport{},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}, nil
}

func (s *searxng) Search(ctx context.Context, query string) ([]Hit, error) {
	form := url.Values{"q": {query}, "categories": {"news"}, "format": {"json"}}
	req, err := http.NewRequestWithContext(ctx, "POST", s.endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	res, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, errors.New("news search unavailable")
	}
	const limit = 512 << 10
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	var out struct {
		Results []Hit `json:"results"`
	}
	if err != nil || len(body) > limit || json.Unmarshal(body, &out) != nil || out.Results == nil {
		return nil, errors.New("invalid news response")
	}
	return out.Results, nil
}

// These are links for the producer. Controld never fetches them.
func otherReports(source string, hits []Hit) []Hit {
	site := func(u *url.URL) string {
		host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
		domain, _ := publicsuffix.EffectiveTLDPlusOne(host)
		return domain
	}
	original, err := preview.ParseURL(source)
	out := []Hit{}
	if err != nil {
		return out
	}
	seen := map[string]bool{site(original): true}
	for _, hit := range hits {
		u, err := preview.ParseURL(hit.URL)
		if err != nil || u.Port() != "" {
			continue
		}
		domain := site(u)
		if _, ok := publicsuffix.PublicSuffix(domain); !ok || seen[domain] {
			continue
		}
		title := strings.TrimSpace(hit.Title)
		if title == "" || len(title) > 1024 || strings.ContainsRune(title, 0) {
			continue
		}
		seen[domain] = true
		out = append(out, Hit{title, u.String()})
		if len(out) == 5 {
			break
		}
	}
	return out
}
