package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"time"
)

type moderatorResult struct {
	CreatedMS int64
	Arrivals  int
	Allowed   bool
	Verified  bool
	VIP       bool
	Names     []string
	ID, Name  string
	Error     string
}

// Check every call, so a revoked grant cannot survive on an open socket.
func (c *FollowClient) moderators(ctx context.Context, owner, actor, action, name string) (moderatorResult, error) {
	var out moderatorResult
	body, _ := json.Marshal(map[string]string{"channel": owner, "actor": actor, "action": action, "name": name})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/internal/moderators", bytes.NewReader(body))
	if err != nil {
		return out, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.client.Do(req)
	if err != nil {
		return out, err
	}
	defer resp.Body.Close()
	if err = json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return out, err
	}
	switch resp.StatusCode {
	case 200:
		return out, nil
	case 400, 403:
		return out, &refusal{resp.StatusCode, out.Error}
	default:
		return out, fmt.Errorf("moderators: %s", resp.Status)
	}
}

// grantActions are the changes to a channel's two lists: its moderators and its VIPs.
var grantActions = []string{"list", "grant", "remove", "vips", "vip", "unvip"}

func (s *Service) manageModerators(ctx context.Context, from caller, channel, action, name string, at time.Time) ([]string, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return nil, err
	}
	owner := ownerOf(stream)
	if s.control == nil || owner == "" || stream != owner+".hang" || from.id == "" || !slices.Contains(grantActions, action) {
		return nil, &refusal{codeForbidden, "channel owner required"}
	}
	result, err := s.control.moderators(ctx, owner, from.id, action, name)
	if err != nil {
		return nil, err
	}
	if action != "list" && action != "vips" {
		err = s.record(ctx, Action{Event: Event{Type: action, Channel: channel, UserID: result.ID, AtMS: at.UnixMilli()}, User: result.Name, ModeratorID: from.id, Moderator: from.name})
	}
	return result.Names, err
}
