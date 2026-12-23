// Package delivery picks the relay each viewer watches from, by the viewer's
// region and by which relays pass their health checks. The relays are listed in
// one JSON file (control/README.md#several-relays).
package delivery

import (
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

// Own is the vendor of the relays we run. Private streams go to no other.
const Own = "own"

// Config is the delivery file.
type Config struct {
	Relays []Relay `json:"relays"`
	// Regions says which countries' viewers belong to a region. Everyone else
	// belongs to DefaultRegion.
	Regions       []Region `json:"regions"`
	DefaultRegion string   `json:"default_region"`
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
	// other relay is healthy.
	Weight *int `json:"weight"`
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
