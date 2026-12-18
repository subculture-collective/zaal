package levels

import (
	"fmt"
	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/points"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

var testDB = pgtest.NewTemplate(auth.Migrate, points.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { testDB.Run(m) }

func TestLevels(t *testing.T) {
	db := testDB.Pool(t)
	ctx := t.Context()
	user := func(name string) *auth.User {
		u := &auth.User{Name: name}
		if err := db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,'streamer',$2,'x') RETURNING id", name, name+"@example.com").Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		return u
	}
	owner, viewer := user("Owner"), user("Viewer")
	actor := viewer
	mux := http.NewServeMux()
	var notified string
	Routes(mux, db, func(*http.Request) (*auth.User, error) { return actor, nil }, func(name, kind string) { notified = name + ":" + kind })
	call := func(method, path, body string, want int, match string) {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/channels/owner/levels"+path, strings.NewReader(body)))
		if w.Code != want || !strings.Contains(w.Body.String(), match) {
			t.Fatalf("%d %s want %d %s", w.Code, w.Body, want, match)
		}
	}
	ids := fmt.Sprintf("[%q]", viewer.ID)
	call("POST", "/badges", ids, 200, "Newcomer")
	for key, n := range map[string]int64{"seed": 300, "other": 10000} {
		channel := owner.ID
		if key == "other" {
			channel = viewer.ID
		}
		if err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			if err := points.Apply(ctx, tx, channel, viewer.ID, key, "grant", n); err != nil {
				return err
			}
			return points.Apply(ctx, tx, channel, viewer.ID, "spent", "spend", -n)
		}); err != nil {
			t.Fatal(err)
		}
	}
	call("POST", "/badges", ids, 200, "Regular")
	call("GET", "", "", 200, `"top":[]`)
	settings := `{"labels":["A","Friend","C","D","E"],"leaderboard":true}`
	call("PUT", "", settings, 403, "")
	actor = owner
	call("PUT", "", `{"labels":["A"]}`, 400, "")
	call("PUT", "", settings, 204, "")
	if notified != "owner:levels" {
		t.Fatal(notified)
	}
	call("POST", "/badges", ids, 200, "Friend")
	call("GET", "", "", 200, `"name":"Viewer","earned":300,"badge":"Friend"`)
	actor = viewer
	call("PUT", "/privacy", `{"hidden":true}`, 204, "")
	actor = nil
	call("GET", "", "", 200, `"top":[]`)
	call("PUT", "/privacy", `{"hidden":false}`, 401, "")
	actor = viewer
	call("PUT", "/privacy", `{"hidden":false}`, 204, "")
	call("GET", "", "", 200, "Viewer")
}
