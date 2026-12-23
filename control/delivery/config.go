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
	// URL is what players connect to.
	URL string `json:"url"`
	// HealthURL answers 2xx while the relay can take viewers.
	HealthURL string `json:"health_url"`
	// Weight is the relay's share of new viewers among its equals, 1 if absent.
	// At 0 the relay keeps the viewers it has and gets new ones only when no
	// other relay is healthy.
	Weight *int `json:"weight"`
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
		for _, address := range []string{r.URL, r.HealthURL} {
			// Not the address itself: it may hold a token.
			if u, err := url.Parse(address); err != nil || u.Scheme != "http" && u.Scheme != "https" || u.Host == "" {
				return fmt.Errorf("relay %q: url and health_url need an http or https URL", r.ID)
			}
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
