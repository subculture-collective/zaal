package delivery

import (
	"context"
	"log"
	"math/rand/v2"
	"net/http"
	"slices"
	"strings"
	"time"
)

// Privacy says whether a broadcast is private: not for everyone who has its
// name. It is the one place that decides which streams may leave our own relays,
// for handing out relays here and for publishing to another vendor.
//
// Today no stream is private, so controld sets none. A mature stream is public
// behind a warning, and the private playlists hold recordings, which no relay
// serves.
type Privacy func(ctx context.Context, broadcast string) (bool, error)

// OwnOnly reports whether broadcast must stay on our own relays. A broadcast
// whose privacy cannot be read stays on them too.
func (p Privacy) OwnOnly(ctx context.Context, broadcast string) bool {
	if p == nil {
		return false
	}
	private, err := p(ctx, broadcast)
	if err != nil {
		log.Printf("delivery: cannot tell whether a stream is private, so only our own relays get it: %v", err)
	}
	return private || err != nil
}

// Broker picks relays and CDNs and watches their health.
type Broker struct {
	Privacy Privacy
	// Client makes the relays' health checks, CDNClient the CDNs'; tests replace
	// them.
	Client, CDNClient *http.Client
	// UsageClient asks our relays how busy they are, with the token UsageToken
	// makes for a relay's host. Without UsageToken it sends none.
	UsageClient *http.Client
	UsageToken  func(host string) string
	// PlaylistURL fills in a CDN's URL for a broadcast, with a token if the CDN
	// needs one. The checks use it.
	PlaylistURL func(template, broadcast string) string
	// Rotation times the viewer tokens of other vendors' relays; tests shorten it.
	Rotation Rotation

	cdns          []*cdn
	cdnCheck      CDNCheck
	relays        []*relay
	regions       map[string]string // by country
	defaultRegion string
	// random returns a number in [0, n); tests replace it.
	random func(n int) int
}

// New returns a broker for the relays and CDNs of a configuration that Load accepts.
// They count as healthy until Run has checked them.
func New(c Config) (*Broker, error) {
	if err := c.check(); err != nil {
		return nil, err
	}
	b := &Broker{
		Client: healthClient(false), CDNClient: healthClient(true), UsageClient: healthClient(true),
		PlaylistURL: func(template, broadcast string) string {
			return strings.ReplaceAll(template, "{broadcast}", broadcast)
		},
		cdnCheck: c.cdnCheck(), regions: map[string]string{}, defaultRegion: c.DefaultRegion, random: rand.IntN,
		Rotation: rotation,
	}
	for _, d := range c.CDNs {
		b.cdns = append(b.cdns, newCDN(d))
	}
	for _, r := range c.Relays {
		relay := newRelay(r)
		if r.Vendor != Own {
			relay.tokens = newViewerTokens(r)
		}
		b.relays = append(b.relays, relay)
	}
	for _, region := range c.Regions {
		for _, country := range region.Countries {
			b.regions[country] = region.ID
		}
	}
	return b, nil
}

// Viewer is what the choice of a relay and a CDN depends on. It is never stored or logged.
type Viewer struct {
	Broadcast string
	// Country is the viewer's, as an ISO 3166-1 alpha-2 code. Empty or unknown
	// puts them in the default region.
	Country string
	// Relay is the ID of the relay the viewer is on, when they renew a token.
	Relay string
	// Slow says that Relay answers and the viewer's picture stutters: they should
	// get another, if one has room.
	Slow bool
	// Failed are the IDs of relays the viewer's player just lost.
	Failed []string
	// CDN and FailedCDNs are the same for CDNs.
	CDN        string
	FailedCDNs []string
	// HLS says that the viewer can watch over LL-HLS instead.
	HLS bool
	// HLSOnly says that the viewer asks only for an LL-HLS address and will not
	// connect to the relay.
	HLSOnly bool
}

// Choice is the relay for a viewer.
type Choice struct {
	Relay
	// RetryMoQ is above 0 when every relay the viewer may use is full: they should
	// start on LL-HLS, and ask again after this long. The relay is still one that
	// serves them, for a player that knows nothing of this.
	RetryMoQ time.Duration
}

// Choose returns the relay for v. It always returns one: when no relay is
// healthy, the checks may be what is broken. Only a configuration without relays
// gives the zero Relay. The URL of another vendor's relay has that vendor's viewer
// token in it.
//
// Another vendor's relay is a choice only for a public broadcast that forwardd is
// publishing there, and while there is a token for its viewers.
func (b *Broker) Choose(ctx context.Context, v Viewer) Choice {
	if len(b.relays) == 0 {
		return Choice{}
	}
	region, ok := b.regions[v.Country]
	if !ok {
		region = b.defaultRegion
	}
	ownOnly := b.Privacy.OwnOnly(ctx, v.Broadcast)
	v.Slow = v.Slow && b.mayLeave(v.Relay)
	tokens := map[*relay]string{}
	pick := func() (*relay, int) {
		var best []*relay
		bestRank := 0
		for _, r := range b.relays {
			if r.Vendor != Own {
				if ownOnly || !r.published.has(v.Broadcast) {
					continue
				}
				if tokens[r] = r.tokens.current(b.Rotation); tokens[r] == "" {
					continue
				}
			}
			rank := r.rank(v, region)
			if len(best) == 0 || rank < bestRank {
				best, bestRank = nil, rank
			}
			if rank == bestRank {
				best = append(best, r)
			}
		}
		return byWeight(best, b.random), bestRank
	}
	chosen, bestRank := pick()
	if len(v.Failed) > 0 && !v.HLSOnly {
		b.recheck(v.Failed)
		// They are all checked at the same time, so this takes no longer than one.
		for range b.relays {
			chosen.awaitRecheck(ctx)
			if !chosen.silent.Load() {
				break
			}
			chosen, bestRank = pick()
		}
	}
	out := Choice{Relay: chosen.Relay}
	kind := "new"
	switch {
	// Without LL-HLS a full relay is better than nothing.
	case bestRank&rankFull != 0 && v.HLS && !v.HLSOnly:
		kind = "full"
		out.RetryMoQ = retryMoQ + time.Duration(b.random(int(retryMoQ/time.Second)))*time.Second
	case chosen.ID == v.Relay:
		kind = "renewal"
	case !v.HLSOnly:
		if v.Slow {
			kind = "slow"
		}
		chosen.usage.hand()
	}
	relaySessions.WithLabelValues(chosen.ID, kind).Inc()
	if token := tokens[chosen]; token != "" {
		out.URL = out.WithToken(token)
	}
	return out
}

// What counts against a relay for a viewer. Each outweighs everything above it.
const (
	rankMove      = 1 << iota // the viewer is not on it
	rankRegion                // it is in another region
	rankVendor                // it is another vendor's
	rankSlow                  // the viewer is on it, and their picture stutters
	rankDrained               // it has weight 0
	rankLeave                 // the viewer is on it, and it is unhealthy
	rankFull                  // it is at its capacity
	rankSilent                // it did not answer after a viewer lost a relay in its region
	rankUnhealthy             // it fails its health checks
	rankFailed                // the viewer just lost it
)

// rank orders the relays for a viewer, the best lowest.
func (r *relay) rank(v Viewer, region string) int {
	failed := slices.Contains(v.Failed, r.ID)
	healthy := r.healthy.Load()
	// A renewal stays where it is, full or not, so that a viewer is not moved for
	// nothing. They leave an unhealthy relay only for one that has room.
	if r.ID == v.Relay && !failed {
		switch {
		case !healthy:
			return rankLeave
		case v.Slow:
			return rankSlow
		}
		return 0
	}
	rank := rankMove
	for _, against := range []struct {
		is   bool
		rank int
	}{
		{r.Region != region, rankRegion},
		{r.Vendor != Own, rankVendor},
		{r.weight() == 0, rankDrained},
		{r.usage.isFull(), rankFull},
		{healthy && r.silent.Load(), rankSilent},
		{!healthy, rankUnhealthy},
		{failed, rankFailed},
	} {
		if against.is {
			rank |= against.rank
		}
	}
	return rank
}

// Viewers leave a slow relay a few at a time. All of them at once would make the
// next one slow, and the relay recovers once enough have left. In a second one in
// leaveShare of its sessions may, or leaveLeast when that is more, as when nothing
// says how many it has.
const (
	leaveShare = 100
	leaveLeast = 5
)

// mayLeave reports whether one more viewer may leave the relay for being slow, and
// counts them.
func (b *Broker) mayLeave(id string) bool {
	i := slices.IndexFunc(b.relays, func(r *relay) bool { return r.ID == id })
	if i < 0 {
		return false
	}
	r := b.relays[i]
	limit := max(leaveLeast, r.usage.connected()/leaveShare)
	r.leaveMu.Lock()
	defer r.leaveMu.Unlock()
	if now := time.Now(); now.Sub(r.leavingSince) >= time.Second {
		r.leavingSince, r.leaving = now, 0
	}
	if r.leaving >= limit {
		return false
	}
	r.leaving++
	return true
}

// byWeight picks one of items, each as often as its weight says.
func byWeight[T interface{ weight() int }](items []T, random func(n int) int) T {
	total := 0
	for _, item := range items {
		total += item.weight()
	}
	if total == 0 {
		return items[random(len(items))]
	}
	n := random(total)
	for _, item := range items {
		if n -= item.weight(); n < 0 {
			return item
		}
	}
	panic("unreachable: n is below the sum of the weights")
}
