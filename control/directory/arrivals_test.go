package directory

import (
	"fmt"
	"maps"
	"strings"
	"testing"
	"time"
)

func TestArrivalsCountNewViewersOfLiveBroadcasts(t *testing.T) {
	f := newFake(t)
	beat := func(viewer int, broadcast, source, referrer string) bool {
		t.Helper()
		w := f.post("a", "application/json", fmt.Sprintf(`{"viewer":"viewer-%016d","broadcast":%q,"source":%q,"referrer":%q}`,
			viewer, broadcast, source, referrer))
		return strings.Contains(w.Body.String(), `"counted":true`)
	}
	// Before the stream starts the viewer is not counted, and says again later.
	if beat(1, "alice.hang", "home", "") {
		t.Fatal("counted while offline")
	}
	f.announced = []string{"alice.hang", "bob.hang"}
	f.channels()
	for _, c := range []struct {
		viewer                      int
		broadcast, source, referrer string
		counted                     bool
	}{
		{1, "alice.hang", "home", "", true},
		// The same viewer is counted once.
		{1, "alice.hang", "browse", "", true},
		{2, "alice.hang", "outside", "old.Forum.example.co.uk", true},
		{3, "alice.hang", "outside", "forum.example.co.uk", true},
		{4, "alice.hang", "outside", "https://example.org/a?b", true},
		// Only an outside site has a domain.
		{5, "alice.hang", "link", "example.org", true},
		{6, "alice.hang", "carrier pigeon", "", false},
		// The same tab moving on arrives at the other channel.
		{1, "bob.hang", "raid", "", true},
	} {
		if got := beat(c.viewer, c.broadcast, c.source, c.referrer); got != c.counted {
			t.Errorf("%+v: counted %v", c, got)
		}
	}
	minute := f.clock.UTC().Truncate(time.Minute)
	at := func(broadcast, source, domain string) Arrival { return Arrival{broadcast, minute, source, domain} }
	want := map[Arrival]int{
		at("alice.hang", "home", ""): 1, at("alice.hang", "outside", "example.co.uk"): 2,
		at("alice.hang", "outside", ""): 1, at("alice.hang", "link", ""): 1, at("bob.hang", "raid", ""): 1,
	}
	if got := f.d.TakeArrivals(); !maps.Equal(got, want) {
		t.Errorf("arrivals: %v, want %v", got, want)
	}
	if got := f.d.TakeArrivals(); len(got) != 0 {
		t.Errorf("taken twice: %v", got)
	}
}
