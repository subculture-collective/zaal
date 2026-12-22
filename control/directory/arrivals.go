package directory

import (
	"context"
	"net"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/net/publicsuffix"
)

// The ways a viewer can reach a watch page, as the player reports them
// (web/src/entry.ts). "outside" comes with the site's domain.
var entrySources = map[string]bool{
	"home": true, "browse": true, "following": true, "reminder": true,
	"raid": true, "link": true, "zaal": true, "outside": true,
}

// maxArrivals bounds what waits to be taken. Anyone can send heartbeats, and
// each made-up domain would be an entry of its own.
const maxArrivals = 10_000

// Arrival is where viewers of a broadcast came from in one minute. It says how
// many, never who.
type Arrival struct {
	Broadcast string
	Minute    time.Time
	Source    string
	// Domain is the outside site's, such as "example.org"; empty otherwise.
	Domain string
}

var hostPattern = regexp.MustCompile(`^[a-z0-9-]+(\.[a-z0-9-]+)+$`)

// domain keeps only the registrable domain of an outside referrer's host, so
// that no subdomain, path or query is ever stored. Anything else is "".
func domain(host string) string {
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if len(host) > 253 || !hostPattern.MatchString(host) || net.ParseIP(host) != nil {
		return ""
	}
	registrable, err := publicsuffix.EffectiveTLDPlusOne(host)
	if err != nil {
		return ""
	}
	return registrable
}

// arrive counts a new viewer of a live broadcast, once, and reports whether
// they are counted. A broadcast that is not live yet counts nothing, so the
// player says again where it came from until it is.
func (d *Directory) arrive(ctx context.Context, key viewerKey, broadcast, source, host string) bool {
	if !entrySources[source] {
		return false
	}
	channels, err := d.cached(ctx)
	if err != nil || !slices.ContainsFunc(channels, func(c Channel) bool { return c.Broadcast == broadcast }) {
		return false
	}
	a := Arrival{Broadcast: broadcast, Minute: d.now().UTC().Truncate(time.Minute), Source: source}
	if source == "outside" {
		a.Domain = domain(host)
	}
	return d.viewers.arrive(key, a)
}

// TakeArrivals returns the viewers counted since it was last called, for
// control/history.
func (d *Directory) TakeArrivals() map[Arrival]int {
	d.viewers.mu.Lock()
	defer d.viewers.mu.Unlock()
	taken := d.viewers.arrivals
	d.viewers.arrivals = map[Arrival]int{}
	return taken
}
