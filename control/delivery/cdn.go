package delivery

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Every CDN is asked for the check stream as a player asks for it: the
// multivariant playlist, a rendition's playlist and its newest part. A page made
// for health checks can be fine while the stream is not.
//
// That is up to three requests every 2 s, some 45 in the 30 s an error rate is
// taken over. When a CDN fails altogether, only failures are left after 30 s, so
// it is out within about 33 s at any threshold, against the 60 s it may take. One
// that fails now and then is a matter of chance: at twice the threshold, 999 in
// 1,000 are out within 60 s, and at the threshold itself 8 in 10.
const (
	cdnCheckEvery = 2 * time.Second
	// For all of a check's requests together.
	cdnCheckTimeout = 3 * time.Second
	cdnWindow       = 30 * time.Second
	// Fewer failures than this in a window say nothing about a rate.
	cdnMinFailures = 3
	// How long a CDN's error rate must stay at half the threshold or less before it
	// gets new viewers again. Half, so that one near the threshold does not come
	// and go.
	cdnCalm = time.Minute
	// When no CDN is healthy, error rates this many points apart count as the same.
	cdnSamePercent = 10

	maxPlaylist = 1 << 20
	maxPart     = 16 << 20
)

type cdn struct {
	CDN
	healthy atomic.Bool
	percent atomic.Int64 // the error rate, rounded
	// Only the check loop uses these.
	checked bool
	window  []cdnSample
	since   time.Time // when the error rate was last too high to come back
}

// cdnSample is one check's requests.
type cdnSample struct {
	at           time.Time
	good, failed int
}

func newCDN(c CDN) *cdn {
	out := &cdn{CDN: c}
	out.set(true)
	cdnErrors.WithLabelValues(c.ID).Set(0)
	return out
}

func (c *cdn) set(healthy bool) {
	c.healthy.Store(healthy)
	value := 0.0
	if healthy {
		value = 1
	}
	cdnHealthy.WithLabelValues(c.ID).Set(value)
}

// ChooseCDN returns the CDN for v's LL-HLS. As with relays there is always one,
// except in a configuration without CDNs, which gives the zero CDN.
//
// When none is healthy, the cause is most likely what they share: the origin, or
// controld's own network. Viewers then get the CDN with the fewest errors. HLS_URL
// would be no way out: it has the same origin, and a server of ours could not
// carry every CDN's viewers.
func (b *Broker) ChooseCDN(ctx context.Context, v Viewer) CDN {
	if len(b.cdns) == 0 {
		return CDN{}
	}
	ownOnly := b.Privacy.OwnOnly(ctx, v.Broadcast)
	var best []*cdn
	bestRank := 0
	for _, c := range b.cdns {
		if ownOnly && c.Vendor != Own {
			continue
		}
		rank := c.rank(v)
		if len(best) == 0 || rank < bestRank {
			best, bestRank = nil, rank
		}
		if rank == bestRank {
			best = append(best, c)
		}
	}
	if bestRank&cdnUnhealthy != 0 {
		best = leastBad(best)
	}
	chosen := byWeight(best, b.random)
	kind := "new"
	if chosen.ID == v.CDN {
		kind = "renewal"
	}
	cdnSessions.WithLabelValues(chosen.ID, kind).Inc()
	return chosen.CDN
}

// The steps of a CDN's rank. Each outweighs everything below it.
const (
	cdnFailed    = 8
	cdnUnhealthy = 4
	cdnDrained   = 2
	cdnOther     = 1
)

// rank orders the CDNs for a viewer, the best lowest. A renewal stays on its CDN,
// whose caches and connection are warm, but not on one that is being drained: the
// player changes CDN between two requests, so that costs the viewer nothing, and
// a drained CDN is empty once the last URL has run out.
func (c *cdn) rank(v Viewer) int {
	rank := 0
	if slices.Contains(v.FailedCDNs, c.ID) {
		rank += cdnFailed
	}
	if !c.healthy.Load() {
		rank += cdnUnhealthy
	}
	if c.weight() == 0 {
		rank += cdnDrained
	}
	if c.ID != v.CDN {
		rank += cdnOther
	}
	return rank
}

// leastBad returns the CDNs whose error rate is about the lowest.
func leastBad(cdns []*cdn) []*cdn {
	percent := make(map[*cdn]int64, len(cdns))
	lowest := int64(100)
	for _, c := range cdns {
		percent[c] = c.percent.Load()
		lowest = min(lowest, percent[c])
	}
	return slices.DeleteFunc(slices.Clone(cdns), func(c *cdn) bool { return percent[c] > lowest+cdnSamePercent })
}

func (b *Broker) runCDNs(ctx context.Context) {
	ticker := time.NewTicker(cdnCheckEvery)
	defer ticker.Stop()
	for {
		b.checkCDNs(ctx)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// checkCDNs asks every CDN for the check stream at once, because only together do
// their answers say whether a missing stream is a CDN's fault: it is not live
// unless another CDN has it.
func (b *Broker) checkCDNs(ctx context.Context) {
	good := make([]int, len(b.cdns))
	errs := make([]error, len(b.cdns))
	var checks sync.WaitGroup
	for i, c := range b.cdns {
		checks.Go(func() {
			good[i], errs[i] = b.playStream(ctx, b.PlaylistURL(c.URL, b.cdnCheck.Broadcast))
		})
	}
	checks.Wait()
	// The next check connects anew, as a new viewer does.
	b.CDNClient.CloseIdleConnections()
	if ctx.Err() != nil {
		return
	}
	live := slices.Contains(errs, nil)
	for i, c := range b.cdns {
		ok, err := good[i], errs[i]
		cdnChecks.WithLabelValues(c.ID, "ok").Add(float64(ok))
		switch {
		case err == nil:
		case errors.Is(err, errMissing) && !live:
			// An answer all the same, from as far back as the origin.
			cdnChecks.WithLabelValues(c.ID, "offline").Inc()
			ok, err = ok+1, nil
		default:
			cdnChecks.WithLabelValues(c.ID, "error").Inc()
		}
		c.observe(time.Now(), ok, err, b.cdnCheck.MaxErrorPercent)
	}
}

// errMissing is a 404: the stream is not live, or the CDN has lost it.
var errMissing = errors.New("status 404")

// playStream fetches a stream's playlist, a rendition's and that one's newest
// part. It returns how many requests succeeded and what stopped it, if anything.
func (b *Broker) playStream(ctx context.Context, address string) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, cdnCheckTimeout)
	defer cancel()
	for i, next := range []func(playlist []byte) string{lastURI, newestPart} {
		playlist, err := b.fetch(ctx, address, maxPlaylist)
		if err != nil {
			return i, err
		}
		if !bytes.HasPrefix(playlist, []byte("#EXTM3U")) {
			return i, errors.New("not a playlist")
		}
		if address, err = follow(address, next(playlist)); err != nil {
			return i, err
		}
	}
	part, err := b.fetch(ctx, address, maxPart)
	if err == nil && len(part) == 0 {
		err = errors.New("an empty part")
	}
	if err != nil {
		return 2, err
	}
	return 3, nil
}

func (b *Broker) fetch(ctx context.Context, address string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, errors.New("bad url")
	}
	res, err := b.CDNClient.Do(req)
	if err != nil {
		return nil, withoutURL(err)
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusNotFound:
		return nil, errMissing
	default:
		return nil, fmt.Errorf("status %d", res.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, limit))
	if err != nil {
		return nil, withoutURL(err)
	}
	return body, nil
}

// follow resolves a playlist's reference. It stays on the CDN's host, so that a
// vendor cannot point controld at an address inside our network.
func follow(address, reference string) (string, error) {
	base, err := url.Parse(address)
	if err != nil {
		return "", errors.New("bad url")
	}
	next, err := base.Parse(reference)
	if err != nil || reference == "" || next.Scheme != base.Scheme || next.Host != base.Host {
		return "", errors.New("a playlist without a file of its own to fetch")
	}
	return next.String(), nil
}

// lastURI returns the last file a playlist lists: in ours, the smallest rendition.
func lastURI(playlist []byte) string {
	last := ""
	for lines := bufio.NewScanner(bytes.NewReader(playlist)); lines.Scan(); {
		if line := strings.TrimSpace(lines.Text()); line != "" && line[0] != '#' {
			last = line
		}
	}
	return last
}

// newestPart returns the last part a playlist lists, or its last segment.
func newestPart(playlist []byte) string {
	at := bytes.LastIndex(playlist, []byte("\n#EXT-X-PART:"))
	if at < 0 {
		return lastURI(playlist)
	}
	line, _, _ := bytes.Cut(playlist[at+1:], []byte("\n"))
	_, uri, _ := bytes.Cut(line, []byte(`URI="`))
	uri, _, _ = bytes.Cut(uri, []byte(`"`))
	return string(uri)
}

// observe takes one check: how many of its requests were answered, and the error
// that ended it, if one did. A failure in the first check counts at once, so a
// restart does not send viewers to a CDN that is down.
func (c *cdn) observe(now time.Time, good int, err error, limit int) {
	first := !c.checked
	c.checked = true
	sample := cdnSample{at: now, good: good}
	if err != nil {
		sample.failed = 1
	}
	c.window = slices.DeleteFunc(append(c.window, sample), func(s cdnSample) bool { return now.Sub(s.at) >= cdnWindow })
	total, failed := 0, 0
	for _, s := range c.window {
		total, failed = total+s.good+s.failed, failed+s.failed
	}
	ratio := float64(failed) / float64(total)
	c.percent.Store(int64(100*ratio + 0.5))
	cdnErrors.WithLabelValues(c.ID).Set(ratio)

	if c.healthy.Load() {
		if failed >= cdnMinFailures && 100*failed > limit*total || first && failed > 0 {
			c.since = now
			c.set(false)
			log.Printf("delivery: cdn %s fails %.0f%% of its checks and gets no new viewers: %v", c.ID, 100*ratio, err)
		}
		return
	}
	if 200*failed > limit*total {
		c.since = now
	} else if now.Sub(c.since) >= cdnCalm {
		c.set(true)
		log.Printf("delivery: cdn %s is healthy again", c.ID)
	}
}
