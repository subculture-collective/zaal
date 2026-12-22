package channel

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"
)

func (ct *channelTest) home(w interface{ Bytes() []byte }) home {
	ct.t.Helper()
	var out home
	if err := json.Unmarshal(w.Bytes(), &out); err != nil {
		ct.t.Fatal(err)
	}
	return out
}

func TestFeaturedChoiceIsClearedWhenItGoes(t *testing.T) {
	ct := newChannelTest(t)
	const path = "/api/channels/alice_1/featured"
	available := map[string]bool{"good": true}
	var broken error
	ct.h.Lookup = func(_ context.Context, _, broadcast, _, id string) (any, error) {
		if broken != nil {
			return nil, broken
		}
		if broadcast != "alice_1.hang" || !available[id] {
			return nil, nil
		}
		return map[string]string{"title": "Best"}, nil
	}
	get := func() home { return ct.home(ct.do("GET", path, "", nil).Body) }
	if got := get(); got.Featured != nil || len(got.Suggested) != 0 {
		t.Fatalf("unset: %+v", got)
	}
	put := func(user string, body any) int { return ct.do("PUT", path, user, body).Code }
	choice := func(id string, names ...string) map[string]any {
		return map[string]any{"featured": Feature{"clip", id}, "suggested": names}
	}
	for name, code := range map[string]int{
		"signed out": put("", choice("good")),
		"other user": put("bob_2", choice("good")),
		"not theirs": put("Alice_1", choice("nope")),
		"unknown":    put("Alice_1", choice("good", "nobody")),
		"itself":     put("Alice_1", choice("good", "alice_1")),
		"bad type":   put("Alice_1", map[string]any{"featured": Feature{"panel", "good"}}),
	} {
		if code < 400 {
			t.Errorf("%s: %d", name, code)
		}
	}
	if code := put("Alice_1", choice("good", "bob_2", "BOB_2", "admin_5")); code != http.StatusOK {
		t.Fatalf("save = %d", code)
	}
	got := get()
	if got.Featured == nil || got.Featured.ID != "good" || len(got.Suggested) != 2 ||
		got.Suggested[0].Broadcast != "bob_2.hang" || got.Suggested[1].Name != "admin_5" {
		t.Fatalf("saved: %+v %+v", got.Featured, got.Suggested)
	}
	// A save of the channel info leaves the choice alone.
	ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", Info{About: "hi"})
	// An error hides it for now and keeps it; a missing item clears it for good.
	broken = errors.New("bucket down")
	if get().Featured != nil {
		t.Fatal("shown although unreadable")
	}
	broken = nil
	if get().Featured == nil {
		t.Fatal("cleared by a passing error")
	}
	available["good"] = false
	if get().Featured != nil {
		t.Fatal("still featured after deletion")
	}
	available["good"] = true
	if get().Featured != nil {
		t.Fatal("the choice was not cleared")
	}
}

func TestSuggestsAtMostFive(t *testing.T) {
	ct := newChannelTest(t)
	for _, name := range []string{"c_one", "c_two", "c_three", "c_four", "c_five", "c_six"} {
		if _, err := ct.pool.Exec(context.Background(),
			"INSERT INTO users (email, name, password_hash, role) VALUES ($1 || '@example.com', $1, 'x', 'streamer')", name); err != nil {
			t.Fatal(err)
		}
	}
	body := map[string]any{"suggested": []string{"c_one", "c_two", "c_three", "c_four", "c_five", "c_six"}}
	if w := ct.do("PUT", "/api/channels/alice_1/featured", "Alice_1", body); w.Code != http.StatusBadRequest {
		t.Fatalf("six = %d %s", w.Code, w.Body)
	}
}
