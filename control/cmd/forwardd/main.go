// Command forwardd publishes the live public broadcasts to the relays of other vendors
// that DELIVERY_CONFIG lists. Without such a relay it says so and ends. See
// services/forward/README.md.
package main

import (
	"cmp"
	"context"
	"log"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/subculture-collective/zaal/control/delivery"
	"github.com/subculture-collective/zaal/control/forward"
	"github.com/subculture-collective/zaal/control/internal/metrics"
	"github.com/subculture-collective/zaal/control/session"
)

// tokenTTL is that of the transcoder's and the packager's tokens. The relay ends the
// session when it is over, and the next process gets a new one.
const tokenTTL = 720 * time.Hour

func main() {
	s := &forward.Supervisor{
		Control: strings.TrimRight(cmp.Or(os.Getenv("CONTROL_INTERNAL_URL"), "http://127.0.0.1:4485"), "/"),
		From:    cmp.Or(os.Getenv("RELAY_URL"), "http://127.0.0.1:4480"),
		Bin:     cmp.Or(os.Getenv("FORWARD_BIN"), "switch-tv-forward"),
	}
	if path := os.Getenv("DELIVERY_CONFIG"); path != "" {
		cfg, err := delivery.Load(path)
		if err != nil {
			log.Fatalf("DELIVERY_CONFIG: %v", err)
		}
		for _, relay := range cfg.Relays {
			if relay.Vendor != delivery.Own {
				s.Relays = append(s.Relays, relay)
			}
		}
	}
	if len(s.Relays) == 0 {
		log.Print("forward: DELIVERY_CONFIG lists no relay of another vendor, so there is nothing to do")
		return
	}
	if path := os.Getenv("RELAY_SIGNING_KEY"); path != "" {
		signer, err := session.LoadSigner(path)
		if err != nil {
			log.Fatalf("RELAY_SIGNING_KEY: %v", err)
		}
		s.Token = func(broadcast string) (string, error) {
			token, _, err := signer.Sign(session.Claims{Subscribe: []string{broadcast}, TTL: tokenTTL})
			return token, err
		}
	}
	metrics.Serve(os.Getenv("METRICS_ADDR"))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	log.Printf("forward: publishing public streams to %d relay(s)", len(s.Relays))
	s.Run(ctx)
}
