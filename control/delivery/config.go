// Package delivery picks the relay each viewer watches from, by the viewer's
// region and by which relays pass their health checks, and the CDN that carries
// their LL-HLS, by weight and error rate. Both are listed in one JSON file
// (control/README.md#several-relays, #several-cdns).
package delivery

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
)

// Own is the vendor of the relays and edges we run. Private streams go to no
// other.
const Own = "own"

// Config is the delivery file. It lists relays, CDNs or both.
type Config struct {
	Relays []Relay `json:"relays"`
	// Regions says which countries' viewers belong to a region. Everyone else
	// belongs to DefaultRegion.
	Regions       []Region `json:"regions"`
	DefaultRegion string   `json:"default_region"`
	CDNs          []CDN    `json:"cdns"`
	// CDNCheck says how the CDNs are checked. Absent: the defaults.
	CDNCheck *CDNCheck `json:"cdn_check"`
}

// Relay is a relay viewers can be sent to.
type Relay struct {
	// ID names the relay in replies, requests and metrics.
	ID     string `json:"id"`
	Region string `json:"region"`
	// Vendor is Own or the name of whoever runs the relay.
	Vendor string `json:"vendor"`
	// URL is what players connect to. Another vendor's holds TokenMark where the
	// token goes: the viewers' own here, and the publisher's in forwardd.
	URL string `json:"url"`
	// HealthURL answers 2xx while the relay can take viewers. Another vendor's
	// relay may have none.
	HealthURL string `json:"health_url"`
	// Weight is the relay's share of new viewers among its equals, 1 if absent.
	// At 0 the relay keeps the viewers it has and gets new ones only when no
	// other relay is healthy and has room.
	Weight *int `json:"weight"`
	// Capacity is how much the relay carries before new viewers go elsewhere.
	// Absent: it is never full. Only for our own relays.
	Capacity *Capacity `json:"capacity"`
	// UsageURL is where the relay says how much of its capacity is in use: its
	// metrics page, or /usage of its relayhealth when it is on another machine.
	UsageURL string `json:"usage_url"`
	// PublishTokenFile holds the token forwardd publishes to another vendor's relay
	// with. Only forwardd reads it.
	PublishTokenFile string `json:"publish_token_file"`
	// ViewerTokens says how controld makes the tokens for another vendor's viewers.
	// Only controld reads the files it names.
	ViewerTokens *ViewerTokens `json:"viewer_tokens"`
}

// TokenMark stands for the token in the URL of another vendor's relay.
const TokenMark = "{token}"

// ViewerTokens is where the subscribe-only tokens of another vendor's relay come
// from. A vendor whose API is unlike Cloudflare's gets a field of its own.
type ViewerTokens struct {
	// CloudflareAPI is the relay's token list in Cloudflare's API:
	// https://api.cloudflare.com/client/v4/accounts/<account>/moq/relays/<relay>/tokens
	CloudflareAPI string `json:"cloudflare_api"`
	// APITokenFile holds the token for that API.
	APITokenFile string `json:"api_token_file"`
	// StateFile is where controld keeps the current token over a restart.
	StateFile string `json:"state_file"`
}

// WithToken returns the address of another vendor's relay for the holder of token.
func (r Relay) WithToken(token string) string {
	return strings.Replace(r.URL, TokenMark, url.PathEscape(token), 1)
}

func (r Relay) weight() int {
	if r.Weight == nil {
		return 1
	}
	return *r.Weight
}

// CDN is a way for LL-HLS to reach viewers: a vendor's network or an edge of ours.
type CDN struct {
	// ID names the CDN in replies, requests and metrics.
	ID string `json:"id"`
	// Vendor is Own or the name of whoever runs the CDN.
	Vendor string `json:"vendor"`
	// URL is the playlist's, with {broadcast} and, where URLs are signed, {token},
	// as in HLS_URL.
	URL string `json:"url"`
	// Weight is the CDN's share of new viewers, 1 if absent; it is how the owner
	// expresses cost. At 0 the CDN gets viewers only when no other is healthy.
	Weight *int `json:"weight"`
}

func (c CDN) weight() int {
	if c.Weight == nil {
		return 1
	}
	return *c.Weight
}

// CDNCheck is what controld asks each CDN for, and how much of it may fail.
type CDNCheck struct {
	// Broadcast is a stream that is always on, DefaultCheckBroadcast if empty.
	Broadcast string `json:"broadcast"`
	// MaxErrorPercent is the highest error rate at which a CDN still gets new
	// viewers, DefaultMaxErrorPercent if 0.
	MaxErrorPercent int `json:"max_error_percent"`
}

const (
	DefaultCheckBroadcast  = "probe.hang"
	DefaultMaxErrorPercent = 10
	// Lower, and the few failures of a CDN that is fine would put it out now and
	// then: a rate is taken over some 45 requests.
	minMaxErrorPercent = 10
	maxMaxErrorPercent = 50
)

// cdnCheck returns the settings with their defaults filled in.
func (c Config) cdnCheck() CDNCheck {
	var check CDNCheck
	if c.CDNCheck != nil {
		check = *c.CDNCheck
	}
	check.Broadcast = cmp.Or(check.Broadcast, DefaultCheckBroadcast)
	check.MaxErrorPercent = cmp.Or(check.MaxErrorPercent, DefaultMaxErrorPercent)
	return check
}

// Region is the countries served from the relays of one region.
type Region struct {
	ID string `json:"id"`
	// Countries are ISO 3166-1 alpha-2 codes in capitals, such as DE.
	Countries []string `json:"countries"`
}

// Load reads and checks the file at path. A field it does not know is an error,
// so that a misspelled setting is not silently ignored.
func Load(path string) (Config, error) {
	var c Config
	file, err := os.Open(path)
	if err != nil {
		return c, err
	}
	defer file.Close()
	d := json.NewDecoder(file)
	d.DisallowUnknownFields()
	if err := d.Decode(&c); err != nil {
		return c, fmt.Errorf("%s: %w", path, err)
	}
	if _, err := d.Token(); err != io.EOF {
		return c, fmt.Errorf("%s: text after the configuration", path)
	}
	if err := c.check(); err != nil {
		return c, fmt.Errorf("%s: %w", path, err)
	}
	return c, nil
}

var (
	idPattern      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,31}$`)
	countryPattern = regexp.MustCompile(`^[A-Z]{2}$`)
)

func isURL(address string) bool {
	u, err := url.Parse(address)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

// checkTokens keeps the two kinds of relay apart: ours take the tokens controld
// signs, and another vendor's takes only its own.
func (r Relay) checkTokens() error {
	if r.Vendor == Own {
		if r.PublishTokenFile != "" || r.ViewerTokens != nil || strings.Contains(r.URL, TokenMark) {
			return errors.New("publish_token_file, viewer_tokens and " + TokenMark + " are for other vendors' relays")
		}
		return nil
	}
	v := r.ViewerTokens
	switch {
	case strings.Count(r.URL, TokenMark) != 1:
		return errors.New("the url of another vendor's relay needs " + TokenMark + " once")
	case r.PublishTokenFile == "":
		return errors.New("another vendor's relay needs a publish_token_file")
	case v == nil || !isURL(v.CloudflareAPI) || v.APITokenFile == "" || v.StateFile == "":
		return errors.New("another vendor's relay needs viewer_tokens with cloudflare_api, api_token_file and state_file")
	}
	return nil
}

func (c Config) check() error {
	if err := c.checkCDNs(); err != nil {
		return err
	}
	// CDNs alone: every viewer gets the one relay in RELAY_URL.
	if len(c.CDNs) > 0 && len(c.Relays) == 0 && len(c.Regions) == 0 && c.DefaultRegion == "" {
		return nil
	}
	ids, regions := map[string]bool{}, map[string]bool{}
	own := false
	for _, r := range c.Relays {
		for _, name := range []string{r.ID, r.Region, r.Vendor} {
			if !idPattern.MatchString(name) {
				return fmt.Errorf("relay %q: id, region and vendor need lower-case letters, digits and hyphens, at most 32", r.ID)
			}
		}
		if ids[r.ID] {
			return fmt.Errorf("relay %q is listed twice", r.ID)
		}
		// The errors never quote an address: it may hold a token.
		if !isURL(r.URL) || !isURL(r.HealthURL) && (r.Vendor == Own || r.HealthURL != "") {
			return fmt.Errorf("relay %q: url and health_url need an http or https URL", r.ID)
		}
		if err := r.checkTokens(); err != nil {
			return fmt.Errorf("relay %q: %w", r.ID, err)
		}
		if r.weight() < 0 {
			return fmt.Errorf("relay %q: weight must be 0 or more", r.ID)
		}
		if err := r.checkCapacity(); err != nil {
			return fmt.Errorf("relay %q: %w", r.ID, err)
		}
		ids[r.ID], regions[r.Region] = true, true
		own = own || r.Vendor == Own
	}
	if !own {
		return errors.New(`need at least one relay with vendor "own", for private streams`)
	}
	if !regions[c.DefaultRegion] {
		return fmt.Errorf("default_region %q has no relay", c.DefaultRegion)
	}
	var seen []string
	for _, region := range c.Regions {
		if !regions[region.ID] {
			return fmt.Errorf("region %q has no relay", region.ID)
		}
		for _, country := range region.Countries {
			if !countryPattern.MatchString(country) {
				return fmt.Errorf("region %q: country %q: need two capital letters, such as DE", region.ID, country)
			}
			if slices.Contains(seen, country) {
				return fmt.Errorf("country %s is listed twice", country)
			}
			seen = append(seen, country)
		}
	}
	return nil
}

func (c Config) checkCDNs() error {
	if len(c.CDNs) == 0 {
		if c.CDNCheck != nil {
			return errors.New("cdn_check needs cdns")
		}
		return nil
	}
	ids := map[string]bool{}
	own := false
	for _, cdn := range c.CDNs {
		for _, name := range []string{cdn.ID, cdn.Vendor} {
			if !idPattern.MatchString(name) {
				return fmt.Errorf("cdn %q: id and vendor need lower-case letters, digits and hyphens, at most 32", cdn.ID)
			}
		}
		if ids[cdn.ID] {
			return fmt.Errorf("cdn %q is listed twice", cdn.ID)
		}
		// Absolute, because controld checks the address that viewers get.
		if u, err := url.Parse(cdn.URL); err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Host == "" || !strings.Contains(u.Path, "/{broadcast}/") {
			return fmt.Errorf("cdn %q: url needs an http or https URL with /{broadcast}/ in it", cdn.ID)
		}
		if cdn.weight() < 0 {
			return fmt.Errorf("cdn %q: weight must be 0 or more", cdn.ID)
		}
		ids[cdn.ID] = true
		own = own || cdn.Vendor == Own
	}
	if !own {
		return errors.New(`need at least one cdn with vendor "own", for private streams`)
	}
	if limit := c.cdnCheck().MaxErrorPercent; limit < minMaxErrorPercent || limit > maxMaxErrorPercent {
		return fmt.Errorf("cdn_check: max_error_percent must be %d to %d, not %d", minMaxErrorPercent, maxMaxErrorPercent, limit)
	}
	return nil
}
