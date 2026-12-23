package delivery

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"sync"
	"sync/atomic"
	"time"
)

// A relay that stops answering just after a check is out after three more, the
// last of which may take the whole timeout: 18 s, within the 30 s an unhealthy
// relay may still get new viewers. It comes back after 25 s of good checks, so a
// relay that comes and goes stays out.
const (
	checkEvery   = 5 * time.Second
	checkTimeout = 3 * time.Second
	failuresDown = 3
	passesUp     = 5
)

type relay struct {
	Relay
	healthy atomic.Bool
	// Only the relay's own check loop uses these.
	checked bool
	streak  int // checks in a row that disagree with healthy
	// nil for a relay without a capacity.
	usage *usage

	// Only for another vendor's relay.
	published lease
	tokens    *viewerTokens
}

func newRelay(r Relay) *relay {
	out := &relay{Relay: r}
	if r.Capacity != nil {
		out.usage = newUsage(r)
	}
	out.set(true)
	return out
}

func (r *relay) set(healthy bool) {
	r.healthy.Store(healthy)
	value := 0.0
	if healthy {
		value = 1
	}
	relayHealthy.WithLabelValues(r.ID).Set(value)
}

// healthClient connects anew for every check, as a new viewer does. A connection
// kept open would hide an expired certificate or a relay that accepts no more. A
// check of several requests keeps its connection until it is done.
func healthClient(several bool) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DisableKeepAlives = !several
	return &http.Client{
		Transport:     transport,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

// Run checks every relay and CDN, reads how busy our relays are, and rotates the tokens of
// other vendors' viewers, until ctx ends.
func (b *Broker) Run(ctx context.Context) {
	var loops sync.WaitGroup
	for _, r := range b.relays {
		if r.tokens != nil {
			loops.Go(func() { r.tokens.run(ctx, b.Rotation) })
		}
		if r.usage != nil {
			loops.Go(func() { b.runUsage(ctx, r) })
		}
		// Whether forwardd can publish to it says enough then.
		if r.HealthURL == "" {
			continue
		}
		loops.Go(func() {
			ticker := time.NewTicker(checkEvery)
			defer ticker.Stop()
			for {
				err := b.check(ctx, r.HealthURL)
				if ctx.Err() != nil {
					return
				}
				r.observe(err)
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
				}
			}
		})
	}
	if len(b.cdns) > 0 {
		loops.Go(func() { b.runCDNs(ctx) })
	}
	loops.Wait()
}

func (b *Broker) check(ctx context.Context, address string) error {
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return errors.New("bad health_url")
	}
	res, err := b.Client.Do(req)
	if err != nil {
		return withoutURL(err)
	}
	_ = res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return fmt.Errorf("status %d", res.StatusCode)
	}
	return nil
}

// withoutURL leaves the URL, which may hold a token, out of a request's error.
func withoutURL(err error) error {
	var failed *url.Error
	if errors.As(err, &failed) {
		return failed.Err
	}
	return err
}

// observe takes the result of one check. The first one counts at once, so a
// restart does not send viewers to a relay that is down.
func (r *relay) observe(err error) {
	ok := err == nil
	if ok == r.healthy.Load() {
		r.checked, r.streak = true, 0
		return
	}
	r.streak++
	need := failuresDown
	if ok {
		need = passesUp
	}
	if r.checked && r.streak < need {
		return
	}
	r.checked, r.streak = true, 0
	r.set(ok)
	if ok {
		log.Printf("delivery: relay %s is healthy again", r.ID)
	} else {
		log.Printf("delivery: relay %s is unhealthy and gets no new viewers: %v", r.ID, err)
	}
}
