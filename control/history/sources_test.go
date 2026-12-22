package history

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/directory"
)

func TestSources(t *testing.T) {
	ht := newHistoryTest(t)
	var waiting map[directory.Arrival]int
	ht.r.Arrivals = func() map[directory.Arrival]int {
		taken := waiting
		waiting = nil
		return taken
	}
	arrived := func(broadcast, source, domain string) directory.Arrival {
		return directory.Arrival{Broadcast: broadcast, Minute: start, Source: source, Domain: domain}
	}
	ht.live(3)
	// The first sample makes the broadcast's row and counts into it.
	waiting = map[directory.Arrival]int{arrived("alice.hang", "home", ""): 2, arrived("alice.hang", "outside", "example.org"): 1,
		// Nobody is broadcasting here, so there is nothing to count into.
		arrived("bob.hang", "home", ""): 5}
	ht.at(0)
	waiting = map[directory.Arrival]int{arrived("alice.hang", "home", ""): 1}
	ht.at(10 * time.Second)

	user := &auth.User{Name: "Alice", Role: auth.Streamer}
	mux := http.NewServeMux()
	Routes(mux, ht.pool, func(*http.Request) (*auth.User, error) { return user, nil }, time.Hour)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/channel/sources", nil))
	var got sourcesReply
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatalf("%d %s: %v", w.Code, w.Body, err)
	}
	want := []sourceCount{{Source: "home", Viewers: 3}, {Source: "outside", Domain: "example.org", Viewers: 1}}
	if !reflect.DeepEqual(got.Total, want) || len(got.Streams) != 1 || !reflect.DeepEqual(got.Streams[0].Sources, want) {
		t.Errorf("%+v", got)
	}
}
