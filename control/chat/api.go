package chat

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/subculture-collective/zaal/control/preview"
)

type apiValue struct {
	Name      string `json:"name"`
	URL       string `json:"url"`
	TimeoutMS int    `json:"timeoutMs"`
	MaxBytes  int    `json:"maxBytes"`
	Field     string `json:"field"`
}

var fieldName = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
var apiToken = regexp.MustCompile(`\$\(api:([a-z0-9-]{1,32})\)`)

func (v apiValue) valid() bool {
	u, err := preview.ParseURL(v.URL)
	return err == nil && u.RawQuery == "" && !strings.ContainsAny(v.URL, "$#{}") &&
		commandName.MatchString(v.Name) && fieldName.MatchString(v.Field) &&
		v.TimeoutMS >= 100 && v.TimeoutMS <= 3000 && v.MaxBytes >= 1 && v.MaxBytes <= 16384
}

func newAPIClient() *http.Client {
	client := preview.PublicClient()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return client
}

// Only the selected scalar can reach chat. Never relay HTTP or decoding errors.
func (v apiValue) fetch(ctx context.Context, client *http.Client) string {
	ctx, cancel := context.WithTimeout(ctx, time.Duration(v.TimeoutMS)*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, v.URL, nil)
	if err != nil {
		return ""
	}
	res, err := client.Do(req)
	if err != nil {
		return ""
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return ""
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, int64(v.MaxBytes)+1))
	var obj map[string]json.RawMessage
	if err != nil || len(body) > v.MaxBytes || json.Unmarshal(body, &obj) != nil {
		return ""
	}
	raw := obj[v.Field]
	var value string
	if json.Unmarshal(raw, &value) == nil {
		return strings.TrimSpace(value)
	}
	if len(raw) > 0 && (raw[0] == '-' || raw[0] >= '0' && raw[0] <= '9') {
		return string(raw)
	}
	return ""
}
