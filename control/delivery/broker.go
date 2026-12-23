package delivery

import (
	"context"
	"log"
	"math/rand/v2"
	"net/http"
	"slices"
	"strings"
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
		Client: healthClient(false), CDNClient: healthClient(true),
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
	// Failed are the IDs of relays the viewer's player just lost.
	Failed []string
	// CDN and FailedCDNs are the same for CDNs.
	CDN        string
	FailedCDNs []string
}

// Choose returns the relay for v. It always returns one: when no relay is
// healthy, the checks may be what is broken. Only a configuration without relays
// gives the zero Relay. The URL of another vendor's relay has that vendor's viewer
// token in it.
//
// Another vendor's relay is a choice only for a public broadcast that forwardd is
// publishing there, and while there is a token for its viewers.
func (b *Broker) Choose(ctx context.Context, v Viewer) Relay {
	if len(b.relays) == 0 {
		return Relay{}
	}
	region, ok := b.regions[v.Country]
	if !ok {
		region = b.defaultRegion
	}
	ownOnly := b.Privacy.OwnOnly(ctx, v.Broadcast)
	var best []*relay
	bestRank := 0
	tokens := map[*relay]string{}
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
	chosen := byWeight(best, b.random)
	kind := "new"
	if chosen.ID == v.Relay {
		kind = "renewal"
	}
	relaySessions.WithLabelValues(chosen.ID, kind).Inc()
	out := chosen.Relay
	if token := tokens[chosen]; token != "" {
		out.URL = out.WithToken(token)
	}
	return out
}

// rank orders the relays for a viewer, the best lowest. Each step outweighs
// everything below it.
func (r *relay) rank(v Viewer, region string) int {
	rank := 0
	failed := slices.Contains(v.Failed, r.ID)
	if failed {
		rank += 32
	}
	if !r.healthy.Load() {
		rank += 16
	}
	// A renewal stays where it is, so that a viewer is not moved for nothing.
	if r.ID == v.Relay && !failed {
		return rank
	}
	if r.weight() == 0 {
		rank += 8
	}
	if r.Vendor != Own {
		rank += 2
	}
	if r.Region != region {
		rank++
	}
	return rank + 1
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
