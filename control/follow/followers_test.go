package follow

import (
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

func TestFollowers(t *testing.T) {
	ft := newFollowTest(t)
	// The shared handler's sessions carry no role, so these do.
	ft.h.user = func(r *http.Request) (*auth.User, error) {
		id := r.Header.Get("X-Test-User")
		if id == "" {
			return nil, nil
		}
		u := &auth.User{ID: id}
		return u, ft.pool.QueryRow(r.Context(), "SELECT role FROM users WHERE id = $1", id).Scan(&u.Role)
	}
	follow := func(follower, channel, at string) {
		ft.exec("INSERT INTO follows (follower_id, channel_id, created_at) VALUES ($1, $2, $3)",
			ft.users[follower], ft.users[channel], at)
	}
	follow("viewer_5", "Alice_1", "2026-01-02T00:00:00Z")
	follow("other_6", "Alice_1", "2026-01-03T00:00:00Z")
	follow("bob_2", "Alice_1", "2026-01-01T00:00:00Z")
	follow("viewer_5", "bob_2", "2026-01-01T00:00:00Z")
	ft.exec("INSERT INTO follow_alert_preferences (user_id, show_name) VALUES ($1, false)", ft.users["other_6"])

	get := func(query, user string, status int) (followerList, []string) {
		t.Helper()
		w := ft.do("GET", "/api/channel/followers"+query, user)
		if w.Code != status {
			t.Fatalf("GET %s as %s = %d %s, want %d", query, user, w.Code, w.Body, status)
		}
		var list followerList
		if err := json.Unmarshal(w.Body.Bytes(), &list); err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, f := range list.Followers {
			got = append(got, f.Name)
		}
		return list, got
	}
	get("", "", http.StatusUnauthorized)
	get("", "viewer_5", http.StatusForbidden)
	get("?sort=name", "Alice_1", http.StatusBadRequest)
	get("?page=0", "Alice_1", http.StatusBadRequest)

	list, got := get("", "Alice_1", http.StatusOK)
	if list.Total != 3 || list.Hidden != 1 || list.Matches != 2 || !slices.Equal(got, []string{"viewer_5", "bob_2"}) {
		t.Fatalf("list = %+v", list)
	}
	if _, got = get("?sort=oldest", "Alice_1", http.StatusOK); !slices.Equal(got, []string{"bob_2", "viewer_5"}) {
		t.Fatalf("oldest = %v", got)
	}
	if list, got = get("?q=VIEW", "Alice_1", http.StatusOK); list.Matches != 1 || list.Total != 3 || !slices.Equal(got, []string{"viewer_5"}) {
		t.Fatalf("search = %+v", list)
	}
	// A search cannot find a hidden name, and its own characters are not a pattern.
	for _, q := range []string{"other", "%25"} {
		if list, got = get("?q="+q, "Alice_1", http.StatusOK); list.Matches != 0 || len(got) != 0 {
			t.Fatalf("search %s = %+v", q, list)
		}
	}
	// Another owner sees their own followers only.
	if list, got = get("", "carol_3", http.StatusOK); list.Total != 0 || len(got) != 0 {
		t.Fatalf("carol's = %+v", list)
	}

	for i := range followerPage {
		name := fmt.Sprintf("fan_%d", i)
		ft.addUser(name, auth.Viewer)
		follow(name, "Alice_1", "2025-01-01T00:00:00Z")
	}
	if list, got = get("", "Alice_1", http.StatusOK); list.Matches != followerPage+2 || len(got) != followerPage {
		t.Fatalf("first page: %d of %d", len(got), list.Matches)
	}
	if _, got = get("?page=2", "Alice_1", http.StatusOK); len(got) != 2 {
		t.Fatalf("second page = %v", got)
	}
}
