package chat

import (
	"bytes"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"time"
)

// Send only the original message or the public description of a moderator
// action. Never forward quoted text, private notes or appeal replies.
func (s *Service) watch(ctx context.Context, msg Message, action, moderator string) {
	if s.control == nil || msg.UserID == botID {
		return
	}
	stream, err := streamFor(msg.Channel)
	owner := ownerOf(stream)
	if err != nil || owner == "" || stream != owner+".hang" {
		return
	}
	data, _ := json.Marshal(map[string]any{"Channel": owner, "UserID": msg.UserID, "ID": msg.ID, "Text": msg.Text, "Held": msg.Pending, "AtMS": msg.ReceivedAtMS, "Action": action, "Moderator": moderator})
	ctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.control.base+"/internal/safety", bytes.NewReader(data))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.control.client.Do(req)
	if err != nil {
		log.Printf("chat: watch log: %v", err)
		return
	}
	resp.Body.Close()
	if resp.StatusCode != 204 {
		log.Printf("chat: watch log returned %d", resp.StatusCode)
	}
}

func (s *Service) watchAction(ctx context.Context, a Action) {
	if a.ModeratorID == "" || a.UserID == "" {
		return
	}
	msg := Message{Channel: a.Channel, UserID: a.UserID, ReceivedAtMS: a.AtMS}
	switch a.Type {
	case "approve", "reject", "delete":
		msg.ID = a.ID
	case "warn", "ban", "unban", "timeout":
	case "appeal":
		a.Type += " " + a.RuleID
	default:
		return
	}
	s.watch(ctx, msg, a.Type, a.Moderator)
}
