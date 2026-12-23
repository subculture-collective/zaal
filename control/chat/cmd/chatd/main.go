// Command chatd runs the chat service behind the Centrifugo gateways.
// Configuration is read from the environment; see deploy/chat/README.md.
package main

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/ipban"
	"github.com/subculture-collective/zaal/control/internal/metrics"
)

func main() {
	addr := cmp.Or(os.Getenv("CHAT_ADDR"), "127.0.0.1:4488")
	natsURL := cmp.Or(os.Getenv("NATS_URL"), "nats://127.0.0.1:4486")
	cfg, err := config()
	if err != nil {
		log.Fatal(err)
	}

	nc, err := nats.Connect(natsURL, nats.Name("chatd"), nats.MaxReconnects(-1))
	if err != nil {
		log.Fatalf("connect to NATS: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	service, err := chat.New(ctx, nc, cfg)
	cancel()
	if err != nil {
		log.Fatal(err)
	}

	go func() {
		ticker := time.NewTicker(15 * time.Second)
		defer ticker.Stop()
		for now := range ticker.C {
			ctx, cancel := context.WithTimeout(context.Background(), 14*time.Second)
			err := service.RunDueTimers(ctx, now)
			cancel()
			if err != nil {
				log.Printf("scheduled timers: %v", err)
			}
		}
	}()

	// One chatd posts each incoming raid, even with multiple replicas.
	if _, err := nc.QueueSubscribe("events.*", "chat-raids", func(msg *nats.Msg) {
		var event events.Event
		var raid events.Raid
		if json.Unmarshal(msg.Data, &event) != nil || event.Test || event.Type != "raid.in" || json.Unmarshal([]byte(event.Value), &raid) != nil || !channelname.Valid(raid.To) {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if _, err := service.SendAutomation(ctx, "chat:"+raid.To+".hang", "raid-in", fmt.Sprintf("Raid from %s with %d viewers", raid.From, raid.Viewers)); err != nil {
			log.Printf("raid announcement: %v", err)
		}
	}); err != nil {
		log.Fatal(err)
	}

	go postReminders(service, cmp.Or(os.Getenv("CONTROL_INTERNAL_URL"), "http://127.0.0.1:4485"))
	metrics.Serve(os.Getenv("CHAT_METRICS_ADDR"))
	if err := service.ServeReplies(nc); err != nil {
		log.Fatal(err)
	}
	if err := serveRemote(service); err != nil {
		log.Fatal(err)
	}
	server := &http.Server{Addr: addr, Handler: service.Handler(), ReadHeaderTimeout: 5 * time.Second}
	log.Printf("chat service on %s with %d blocked terms", addr, len(cfg.Blocklist))
	log.Fatal(server.ListenAndServe())
}

// serveRemote answers the gateways on other servers at CHAT_REMOTE_ADDR, if set. It has a
// listener of its own because it believes less of what a gateway says.
func serveRemote(service *chat.Service) error {
	addr := os.Getenv("CHAT_REMOTE_ADDR")
	if addr == "" {
		return nil
	}
	key, err := chattoken.LoadPublicKey(os.Getenv("CHAT_REMOTE_PUBLIC_KEY"))
	if err != nil {
		return fmt.Errorf("CHAT_REMOTE_PUBLIC_KEY: %w", err)
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return fmt.Errorf("CHAT_REMOTE_ADDR: %w", err)
	}
	server := &http.Server{Handler: service.RemoteHandler(key), ReadHeaderTimeout: 5 * time.Second}
	log.Printf("chat service for remote gateways on %s", addr)
	go func() { log.Fatal(server.Serve(listener)) }()
	return nil
}

func config() (chat.Config, error) {
	var cfg chat.Config
	cfg.Builtin = func(_ string, text string) string {
		// Keep !room <link> usable for channels that chose room as their clip command.
		if !strings.HasPrefix(text, "!") {
			return ""
		}
		fields := strings.Fields(text)
		if len(fields) >= 2 && strings.EqualFold(fields[0], "!room") {
			switch strings.ToLower(fields[1]) {
			case "open", "close":
				return "room"
			}
		}
		if strings.EqualFold(text, "!video") {
			return "video"
		}
		if strings.EqualFold(text, "!points") {
			return "points"
		}
		return ""
	}
	// controld's internal API, which keeps the follows that followers-only chat checks.
	// It also keeps the channels' emotes, which emote-only chat lets through.
	control := cmp.Or(os.Getenv("CONTROL_INTERNAL_URL"), "http://127.0.0.1:4485")
	if enabled, err := ipban.Enabled(); err != nil {
		return cfg, err
	} else if enabled {
		cfg.CheckSend = ipban.CheckSend(strings.TrimSuffix(control, "/"))
	}
	cfg.Control = chat.NewFollowClient(control)
	previous := cfg.Builtin
	cfg.Builtin = func(channel string, text string) string {
		if strings.HasPrefix(strings.ToLower(text), "/predict ") {
			return "predict"
		}
		if previous != nil {
			return previous(channel, text)
		}
		return ""
	}
	cfg.Follows = cfg.Control
	cfg.Emotes = chat.NewEmoteClient(control)
	if path := os.Getenv("CHAT_BLOCKLIST"); path != "" {
		data, err := os.ReadFile(path)
		if err != nil {
			return cfg, fmt.Errorf("CHAT_BLOCKLIST: %w", err)
		}
		for line := range strings.Lines(string(data)) {
			if term := strings.TrimSpace(line); term != "" && !strings.HasPrefix(term, "#") {
				cfg.Blocklist = append(cfg.Blocklist, term)
			}
		}
	}
	if value := os.Getenv("CHAT_USER_INTERVAL"); value != "" {
		d, err := time.ParseDuration(value)
		if err != nil || d <= 0 {
			return cfg, fmt.Errorf("CHAT_USER_INTERVAL %q: need a duration such as 1s", value)
		}
		cfg.UserInterval = d
	}
	if value := os.Getenv("CHAT_USER_BURST"); value != "" {
		n, err := strconv.Atoi(value)
		if err != nil || n < 1 {
			return cfg, fmt.Errorf("CHAT_USER_BURST %q: need a number of messages", value)
		}
		cfg.UserBurst = n
	}
	if value := os.Getenv("CHAT_BATCH_INTERVAL"); value != "" {
		d, err := time.ParseDuration(value)
		if err != nil || d <= 0 {
			return cfg, fmt.Errorf("CHAT_BATCH_INTERVAL %q: need a duration such as 150ms", value)
		}
		cfg.BatchInterval = d
	}
	if value := os.Getenv("CHAT_BATCH_RATE"); value != "" {
		n, err := strconv.Atoi(value)
		if err != nil || n < 1 {
			return cfg, fmt.Errorf("CHAT_BATCH_RATE %q: need a number of messages a second", value)
		}
		cfg.BatchRate = n
	}
	return cfg, nil
}
