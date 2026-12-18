package channel

import (
	"encoding/json"
	"testing"
)

func TestGoals(t *testing.T) {
	c := newChannelTest(t)
	const path = "/api/channels/alice_1/goals"
	g := goals{Kind: "custom", Label: "Wins", Current: 3, Target: 10, Items: []string{"Second", "First"}}
	for user, status := range map[string]int{"": 401, "bob_2": 403, "Alice_1": 200} {
		if w := c.do("PUT", path, user, g); w.Code != status {
			t.Fatalf("%s: %d", user, w.Code)
		}
	}
	read := func() goals {
		var got goals
		w := c.do("GET", "/api/goals/"+c.users["Alice_1"], "", nil)
		if json.Unmarshal(w.Body.Bytes(), &got) != nil || w.Code != 200 {
			t.Fatal(w.Body.String())
		}
		return got
	}
	if got := read(); got.Current != 3 || len(got.Items) != 2 || got.Items[0] != "Second" {
		t.Fatal(got)
	}
	g.Target = 0
	if c.do("PUT", path, "Alice_1", g).Code != 400 {
		t.Fatal("accepted zero target")
	}
	g.Kind = "followers"
	g.Target = 20
	c.do("PUT", path, "Alice_1", g)
	if got := read(); got.Label != "Followers" || got.Current != 0 {
		t.Fatal(got)
	}
	if _, err := c.pool.Exec(t.Context(), "INSERT INTO follows VALUES ($1,$2)", c.users["bob_2"], c.users["Alice_1"]); err != nil {
		t.Fatal(err)
	}
	var snapshot struct {
		Followers int `json:"followers"`
	}
	w := c.do("GET", path, "", nil)
	if json.Unmarshal(w.Body.Bytes(), &snapshot) != nil || snapshot.Followers != 1 {
		t.Fatal(w.Body.String())
	}
	if w := c.do("PUT", path, "Alice_1", goals{Items: []string{}}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if got := read(); got.Kind != "" || len(got.Items) != 0 {
		t.Fatal(got)
	}
}

func TestGoalCrossing(t *testing.T) {
	c := newChannelTest(t)
	calls := 0
	c.h.Publish = func(owner, kind, value string) {
		if owner != c.users["Alice_1"] || kind != "goal.reached" || value != "10" {
			t.Fatal(owner, kind, value)
		}
		calls++
	}
	for i, n := range []int32{9, 10, 11, 8, 10} {
		g := goals{Kind: "custom", Label: "Wins", Current: n, Target: 10, Items: []string{}}
		if i == 2 {
			g.Items = []string{"Changed ticker"}
		}
		if w := c.do("PUT", "/api/channels/alice_1/goals", "Alice_1", g); w.Code != 200 {
			t.Fatal(w.Body.String())
		}
	}
	if calls != 2 {
		t.Fatal(calls)
	}
}
