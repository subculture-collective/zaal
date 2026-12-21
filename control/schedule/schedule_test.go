package schedule_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/follow"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/schedule"
)

var scheduleDB = pgtest.NewTemplate(auth.Migrate, follow.Migrate, schedule.Migrate, schedule.Migrate)

func TestMain(m *testing.M) { scheduleDB.Run(m) }

// A break hides its entries from everyone but the owner and keeps their reminders back; ending
// it brings them back.
func TestVacation(t *testing.T) {
	pool := scheduleDB.Pool(t)
	ids := map[string]string{}
	for name, role := range map[string]auth.Role{"alice": auth.Streamer, "bob": auth.Streamer} {
		var id string
		if err := pool.QueryRow(t.Context(), "INSERT INTO users (email,name,password_hash,role) VALUES ($1,$2,'x',$3) RETURNING id",
			name+"@example.com", name, role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids[name] = id
	}
	public, internal := http.NewServeMux(), http.NewServeMux()
	schedule.Routes(public, internal, pool, func(r *http.Request) (*auth.User, error) {
		if id := ids[r.Header.Get("X-Test-User")]; id != "" {
			return &auth.User{ID: id}, nil
		}
		return nil, nil
	})
	do := func(mux *http.ServeMux, method, path, user, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("X-Test-User", user)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s by %q: %d %s", method, path, user, w.Code, w.Body)
		}
		return w.Body.String()
	}
	const base = "/api/channels/alice/"
	at := func(d time.Duration) string { return time.Now().Add(d).UTC().Format(time.RFC3339) }
	span := func(from, to time.Duration) string {
		return fmt.Sprintf(`{"starts_at":%q,"ends_at":%q}`, at(from), at(to))
	}
	// One stream due for its reminder, one after the break.
	for _, d := range []time.Duration{5 * time.Minute, 72 * time.Hour} {
		do(public, "POST", base+"schedule", "alice", fmt.Sprintf(`{"starts_at":%q}`, at(d)), 204)
	}
	listed := func(user string) (int, bool) {
		t.Helper()
		var got struct {
			Streams  []struct{} `json:"streams"`
			Vacation *struct{}  `json:"vacation"`
		}
		if err := json.Unmarshal([]byte(do(public, "GET", base+"schedule", user, "", 200)), &got); err != nil {
			t.Fatal(err)
		}
		return len(got.Streams), got.Vacation != nil
	}

	do(public, "PUT", base+"vacation", "", span(0, time.Hour), 401)
	do(public, "PUT", base+"vacation", "bob", span(0, time.Hour), 403)
	do(public, "PUT", base+"vacation", "alice", span(time.Hour, time.Hour), 400)
	do(public, "PUT", base+"vacation", "alice", span(-2*time.Hour, -time.Hour), 400)
	do(public, "PUT", base+"vacation", "alice", span(-time.Hour, 24*time.Hour), 204)
	if n, away := listed(""); n != 1 || !away {
		t.Fatalf("visitor during the break: %d streams, break %v", n, away)
	}
	if n, _ := listed("alice"); n != 2 {
		t.Fatalf("owner during the break: %d streams", n)
	}
	do(internal, "POST", "/internal/schedule/claim", "", "", 204)
	do(public, "DELETE", base+"vacation", "bob", "", 403)
	do(public, "DELETE", base+"vacation", "alice", "", 204)
	if n, away := listed(""); n != 2 || away {
		t.Fatalf("after the break: %d streams, break %v", n, away)
	}
	do(internal, "POST", "/internal/schedule/claim", "", "", 200)

	// A break that is over is not reported.
	if _, err := pool.Exec(t.Context(), "INSERT INTO schedule_vacations VALUES ($1, now()-interval '2 days', now()-interval '1 day')", ids["alice"]); err != nil {
		t.Fatal(err)
	}
	if n, away := listed(""); n != 2 || away {
		t.Fatalf("past break: %d streams, break %v", n, away)
	}
}
