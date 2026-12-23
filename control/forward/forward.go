// Package forward publishes the live public broadcasts to other vendors' relays. It
// keeps one switch-tv-forward process (services/forward) running for each broadcast
// and relay, so that nothing a vendor does reaches our own relay's publishers.
//
// Which broadcasts are public is controld's answer, asked for about twice a second.
// Without one nothing is published.
package forward

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/subculture-collective/zaal/control/delivery"
)

const (
	// A stream has two seconds from going live to being on offer at the vendor.
	syncEvery   = 500 * time.Millisecond
	syncTimeout = 2 * time.Second
	// How long an answer of controld's holds. A restart of controld is shorter, so it
	// cuts nobody off.
	answerHolds = 5 * time.Second

	backoffMin = time.Second
	backoffMax = 15 * time.Second
	// A process that published for this long was working, so the next failure starts
	// from backoffMin again.
	backoffReset = 10 * time.Second
	// How long a process has to withdraw its broadcast before it is killed.
	stopTimeout = 2 * time.Second
)

// Supervisor runs the processes.
type Supervisor struct {
	// Relays are the relays of other vendors to publish to.
	Relays []delivery.Relay
	// Control is controld's internal API, such as http://127.0.0.1:4485.
	Control string
	// From is our own relay, and Token signs a token to watch one broadcast there.
	// A nil Token is for a relay that needs none.
	From  string
	Token func(broadcast string) (string, error)
	// Bin is the switch-tv-forward binary.
	Bin string

	// changed asks for a report to controld at once.
	changed chan struct{}
	mu      sync.Mutex
	// published are the broadcasts on offer, by relay ID.
	published map[string][]string
}

type target struct{ relay, broadcast string }

type worker struct {
	stop context.CancelFunc
	done chan struct{}
}

// Run publishes until ctx ends, and returns once every process has stopped.
func (s *Supervisor) Run(ctx context.Context) {
	s.changed = make(chan struct{}, 1)
	s.published = map[string][]string{}
	workers := map[target]*worker{}
	defer func() {
		for _, w := range workers {
			w.stop()
		}
		for _, w := range workers {
			<-w.done
		}
	}()
	ticker := time.NewTicker(syncEvery)
	defer ticker.Stop()
	var broadcasts []string
	var answered time.Time
	silent := false
	for {
		asked := time.Now()
		public, err := s.sync(ctx)
		if ctx.Err() != nil {
			return
		}
		if (err != nil) != silent {
			silent = err != nil
			if silent {
				log.Printf("forward: controld does not say which streams are public: %v", err)
			} else {
				log.Print("forward: controld answers again")
			}
		}
		if err == nil {
			broadcasts, answered = public, asked
		} else if time.Since(answered) > answerHolds {
			broadcasts = nil
		}
		s.apply(ctx, workers, broadcasts)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		case <-s.changed:
		}
	}
}

// sync tells controld what is published and asks what may be.
func (s *Supervisor) sync(ctx context.Context) ([]string, error) {
	s.mu.Lock()
	body, err := json.Marshal(delivery.SyncRequest{Published: s.published})
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, syncTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.Control+"/internal/delivery", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("status %d", res.StatusCode)
	}
	var reply delivery.SyncReply
	if err := json.NewDecoder(res.Body).Decode(&reply); err != nil {
		return nil, err
	}
	if reply.Broadcasts == nil {
		return nil, errors.New("the reply has no list of broadcasts")
	}
	return reply.Broadcasts, nil
}

// apply starts and stops workers so that broadcasts are published to every relay and
// nothing else is.
func (s *Supervisor) apply(ctx context.Context, workers map[target]*worker, broadcasts []string) {
	for t, w := range workers {
		select {
		case <-w.done:
			delete(workers, t)
			continue
		default:
		}
		if !slices.Contains(broadcasts, t.broadcast) {
			w.stop()
		}
	}
	for _, relay := range s.Relays {
		for _, broadcast := range broadcasts {
			t := target{relay.ID, broadcast}
			// One that is still stopping is started again once it has gone.
			if workers[t] != nil {
				continue
			}
			ctx, stop := context.WithCancel(ctx)
			w := &worker{stop: stop, done: make(chan struct{})}
			workers[t] = w
			go func() {
				defer close(w.done)
				s.keep(ctx, relay, broadcast)
			}()
		}
	}
}

// keep runs the process for one broadcast and relay again and again until ctx ends.
func (s *Supervisor) keep(ctx context.Context, relay delivery.Relay, broadcast string) {
	wait := backoffMin
	for {
		processStarts.WithLabelValues(relay.ID).Inc()
		var since time.Time // when it was published
		err := s.publish(ctx, relay, broadcast, func() {
			since = time.Now()
			log.Printf("forward: %s is published to %s", broadcast, relay.ID)
			s.report(relay.ID, broadcast, true)
		})
		s.report(relay.ID, broadcast, false)
		if ctx.Err() != nil {
			log.Printf("forward: %s is no longer published to %s", broadcast, relay.ID)
			return
		}
		if !since.IsZero() && time.Since(since) >= backoffReset {
			wait = backoffMin
		}
		processFailures.WithLabelValues(relay.ID).Inc()
		// Up to half off, so that all streams do not come back to a relay at once.
		pause := wait - rand.N(wait/2)
		log.Printf("forward: %s to %s ended, starting again in %v: %v", broadcast, relay.ID, pause.Round(time.Millisecond), err)
		wait = min(2*wait, backoffMax)
		select {
		case <-ctx.Done():
			return
		case <-time.After(pause):
		}
	}
}

// report records what is on offer at a relay and lets controld know now.
func (s *Supervisor) report(relay, broadcast string, published bool) {
	s.mu.Lock()
	list := slices.DeleteFunc(slices.Clone(s.published[relay]), func(b string) bool { return b == broadcast })
	if published {
		list = append(list, broadcast)
	}
	s.published[relay] = list
	broadcastsPublished.WithLabelValues(relay).Set(float64(len(list)))
	s.mu.Unlock()
	select {
	case s.changed <- struct{}{}:
	default:
	}
}

// environment is what a process gets, tokens included, which must not be arguments:
// anyone on the machine can read those.
func (s *Supervisor) environment(relay delivery.Relay, broadcast string) ([]string, error) {
	// Read every time, so that a new token is taken up without a restart.
	raw, err := os.ReadFile(relay.PublishTokenFile)
	if err != nil {
		return nil, fmt.Errorf("publish_token_file: %w", err)
	}
	token := string(bytes.TrimSpace(raw))
	if token == "" {
		return nil, errors.New("publish_token_file is empty")
	}
	env := []string{"FORWARD_FROM=" + s.From, "FORWARD_TO=" + relay.WithToken(token)}
	if s.Token != nil {
		ours, err := s.Token(broadcast)
		if err != nil {
			return nil, err
		}
		env = append(env, "FORWARD_FROM_TOKEN="+ours)
	}
	// Where the certificate roots are, if someone said so. Nothing else is passed on.
	for _, name := range []string{"SSL_CERT_FILE", "SSL_CERT_DIR"} {
		if value, ok := os.LookupEnv(name); ok {
			env = append(env, name+"="+value)
		}
	}
	return env, nil
}
