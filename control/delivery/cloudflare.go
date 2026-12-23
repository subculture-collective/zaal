package delivery

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

// cloudflareTokens is Cloudflare's API for the tokens of a MoQ relay, as its reference
// describes it (read on 2026-12-23):
// https://developers.cloudflare.com/api/resources/moq/subresources/relays/subresources/tokens/
//
// A relay takes at most 10 tokens, the two it is made with included. A revoked token
// stops working within seconds, and connections already open with it stay open.
type cloudflareTokens struct {
	url string
	// tokenFile is read for every request, so a new API token needs no restart.
	tokenFile string
}

var cloudflareClient = &http.Client{
	Timeout: 10 * time.Second,
	// A redirect would take the API token elsewhere.
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

type cloudflareReply struct {
	Success bool `json:"success"`
	Errors  []struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"errors"`
	Result struct {
		Issuers []struct {
			Type   string            `json:"type"`
			Tokens []cloudflareToken `json:"cloudflare_tokens"`
		} `json:"issuers"`
	} `json:"result"`
}

type cloudflareToken struct {
	ID         string   `json:"jti"`
	Label      string   `json:"label"`
	Operations []string `json:"operations"`
	Secret     string   `json:"secret"` // only in the reply that makes it
}

// tokens are those of the one issuer type we know; the reference says to pass over others.
func (r cloudflareReply) tokens() []cloudflareToken {
	var out []cloudflareToken
	for _, issuer := range r.Result.Issuers {
		if issuer.Type == "cloudflare_jwt" {
			out = append(out, issuer.Tokens...)
		}
	}
	return out
}

func (c *cloudflareTokens) Create(ctx context.Context, label string, expires time.Time) (string, string, error) {
	reply, err := c.do(ctx, http.MethodPost, c.url, map[string]any{
		"operations": []string{"subscribe"},
		"label":      label,
		"expires":    expires.UTC().Format(time.RFC3339),
	})
	if err != nil {
		return "", "", err
	}
	tokens := reply.tokens()
	if len(tokens) != 1 || tokens[0].ID == "" || tokens[0].Secret == "" {
		return "", "", errors.New("the reply has no token")
	}
	// Every viewer gets this one, so it must not let them publish.
	if !slices.Equal(tokens[0].Operations, []string{"subscribe"}) {
		return "", "", errors.Join(errors.New("the new token can do more than subscribe"), c.Revoke(ctx, tokens[0].ID))
	}
	return tokens[0].ID, tokens[0].Secret, nil
}

func (c *cloudflareTokens) List(ctx context.Context, label string) ([]string, error) {
	reply, err := c.do(ctx, http.MethodGet, c.url, nil)
	if err != nil {
		return nil, err
	}
	var ids []string
	for _, token := range reply.tokens() {
		if token.Label == label {
			ids = append(ids, token.ID)
		}
	}
	return ids, nil
}

func (c *cloudflareTokens) Revoke(ctx context.Context, id string) error {
	_, err := c.do(ctx, http.MethodDelete, strings.TrimRight(c.url, "/")+"/"+url.PathEscape(id), nil)
	return err
}

// do makes one request. Its errors hold no token and no address.
func (c *cloudflareTokens) do(ctx context.Context, method, address string, body any) (cloudflareReply, error) {
	var reply cloudflareReply
	apiToken, err := os.ReadFile(c.tokenFile)
	if err != nil {
		return reply, err
	}
	var payload io.Reader = http.NoBody
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return reply, err
		}
		payload = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, address, payload)
	if err != nil {
		return reply, errors.New("bad cloudflare_api")
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(apiToken)))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := cloudflareClient.Do(req)
	if err != nil {
		var failed *url.Error
		if errors.As(err, &failed) {
			err = failed.Err
		}
		return reply, err
	}
	defer res.Body.Close()
	err = json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&reply)
	if res.StatusCode > 299 || err == nil && !reply.Success {
		if len(reply.Errors) > 0 {
			return reply, fmt.Errorf("status %d: %s (code %d)", res.StatusCode, reply.Errors[0].Message, reply.Errors[0].Code)
		}
		return reply, fmt.Errorf("status %d", res.StatusCode)
	}
	if err != nil {
		return reply, errors.New("the reply is not the JSON the reference describes")
	}
	return reply, nil
}
