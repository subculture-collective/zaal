package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
)

func postReminders(service *chat.Service, control string) {
	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		err := reminder(ctx, control, service.SendAutomation)
		cancel()
		if err != nil {
			log.Printf("stream reminder: %v", err)
		}
	}
}

func reminder(ctx context.Context, control string, post func(context.Context, string, string, string) (chat.Message, error)) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(control, "/")+"/internal/schedule/claim", nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode == http.StatusNoContent {
		return nil
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("claim: %s", res.Status)
	}
	var item struct{ Broadcast, ID string }
	if err = json.NewDecoder(res.Body).Decode(&item); err != nil {
		return err
	}
	_, err = post(ctx, "chat:"+item.Broadcast, "schedule-"+item.ID, "Going live soon! The scheduled stream starts in less than 10 minutes.")
	return err
}
