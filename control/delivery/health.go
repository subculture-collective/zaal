package delivery

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"slices"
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

// A region that dies takes all its relays along, and the checks above need up to 18 s to
// see it. So when a viewer reports a lost relay, the broker checks that relay's region at
// once, at most once in recheckEvery, and the viewer waits for the relay they would get to
// answer. The report itself counts for nobody else: anyone can send one.
const (
	recheckEvery   = time.Second
	recheckTimeout = time.Second
)

type relay struct {
	Relay
	healthy atomic.Bool
	// Only the relay's own check loop uses these.
	checked bool
	streak  int // checks in a row that disagree with healthy
	// nil for a relay without a capacity.
	usage *usage

	// It did not answer the check after a report, nor any since.
	silent    atomic.Bool
	recheckMu sync.Mutex
	recheckAt time.Time
	rechecked chan struct{} // closed once the latest one is done

	// How many viewers have left it for being slow since leavingSince.
	leaveMu      sync.Mutex
	leavingSince time.Time
	leaving      int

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

// recheck checks the relays in the regions of the lost ones, without waiting.
func (b *Broker) recheck(lost []string) {
	regions := map[string]bool{}
	for _, r := range b.relays {
		if slices.Contains(lost, r.ID) {
			regions[r.Region] = true
		}
	}
	for _, r := range b.relays {
		if regions[r.Region] && r.HealthURL != "" {
			b.recheckOne(r)
		}
	}
}

func (b *Broker) recheckOne(r *relay) {
	r.recheckMu.Lock()
	defer r.recheckMu.Unlock()
	if time.Since(r.recheckAt) < recheckEvery {
		return
	}
	done := make(chan struct{})
	r.recheckAt, r.rechecked = time.Now(), done
	// Not the viewer's context: others wait for it too.
	go func() {
		defer close(done)
		ctx, cancel := context.WithTimeout(context.Background(), recheckTimeout)
		defer cancel()
		err := b.check(ctx, r.HealthURL)
		if was := r.silent.Swap(err != nil); err != nil && !was {
			log.Printf("delivery: relay %s does not answer after a viewer lost a relay in its region, and is the last choice for new viewers until it does: %v", r.ID, err)
		}
	}()
}

// awaitRecheck waits for the check that a report started, if there is one.
func (r *relay) awaitRecheck(ctx context.Context) {
	r.recheckMu.Lock()
	done := r.rechecked
	r.recheckMu.Unlock()
	if done == nil {
		return
	}
	select {
	case <-done:
	case <-ctx.Done():
	}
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
	if ok {
		r.silent.Store(false)
	}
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
