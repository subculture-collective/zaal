package chat

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"github.com/subculture-collective/zaal/control/internal/intake"
)

// Never send ordinary messages into the intake stream. Settings are checked
// again in the transaction, including when delivery follows a restart.
func (c *FollowClient) deckSubmission(ctx context.Context, channel, text string) bool {
	if c == nil {
		return false
	}
	lower := strings.ToLower(text)
	question := intake.QuestionText(text) != ""
	if !question && !strings.Contains(lower, "https://") && !strings.Contains(lower, "http://") {
		return false
	}
	req, err := http.NewRequestWithContext(ctx, "GET", c.base+"/internal/deck/"+url.PathEscape(channel)+"/command", nil)
	if err != nil {
		return false
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	var prefix string
	return resp.StatusCode == 200 && json.NewDecoder(resp.Body).Decode(&prefix) == nil && (question || intake.MatchesPrefix(text, prefix))
}
