package layout_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/layout"
)

var layoutDB = pgtest.NewTemplate(auth.Migrate, layout.Migrate, layout.Migrate)

func TestMain(m *testing.M) { layoutDB.Run(m) }

// Each person reads back what they saved, and nobody else's; a bad document changes nothing.
func TestLayouts(t *testing.T) {
	pool := layoutDB.Pool(t)
	ids := map[string]string{}
	for _, name := range []string{"alice", "bob"} {
		var id string
		if err := pool.QueryRow(t.Context(), "INSERT INTO users (email,name,password_hash,role) VALUES ($1,$2,'x','streamer') RETURNING id",
			name+"@example.com", name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids[name] = id
	}
	mux := http.NewServeMux()
	layout.Routes(mux, pool, func(r *http.Request) (*auth.User, error) {
		if id := ids[r.Header.Get("X-Test-User")]; id != "" {
			return &auth.User{ID: id}, nil
		}
		return nil, nil
	})
	do := func(method, user, body string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/api/desk/layouts", strings.NewReader(body))
		req.Header.Set("X-Test-User", user)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s by %q: %d %s", method, user, w.Code, w.Body)
		}
		if got := w.Header().Get("Cache-Control"); got != "private, no-store" {
			t.Fatalf("Cache-Control %q", got)
		}
		return w.Body.String()
	}
	read := func(user string) layout.Doc {
		t.Helper()
		var doc layout.Doc
		if err := json.Unmarshal([]byte(do("GET", user, "", 200)), &doc); err != nil {
			t.Fatal(err)
		}
		return doc
	}

	do("GET", "", "", 401)
	do("PUT", "", `{}`, 401)
	if doc := read("alice"); doc.Active != "" || doc.Layouts == nil || len(doc.Layouts) != 0 {
		t.Fatalf("nothing saved: %+v", doc)
	}

	saved := `{"active":"l-1","layouts":[{"id":"l-1","name":"  Late show ","base":"essentials","panels":[{"id":"metadata","width":2},{"id":"activity","width":4}]}]}`
	do("PUT", "alice", saved, 204)
	doc := read("alice")
	if doc.Active != "l-1" || len(doc.Layouts) != 1 || doc.Layouts[0].Name != "Late show" || len(doc.Layouts[0].Panels) != 2 || doc.Layouts[0].Panels[1].Width != 4 {
		t.Fatalf("alice: %+v", doc)
	}
	if doc := read("bob"); len(doc.Layouts) != 0 {
		t.Fatalf("bob sees %+v", doc)
	}

	for name, body := range map[string]string{
		"not JSON":       `{`,
		"unknown field":  `{"active":"","layouts":[],"extra":1}`,
		"empty name":     `{"layouts":[{"id":"a","name":" ","panels":[]}]}`,
		"long name":      `{"layouts":[{"id":"a","name":"` + strings.Repeat("x", 41) + `","panels":[]}]}`,
		"same ID twice":  `{"layouts":[{"id":"a","name":"A","panels":[]},{"id":"a","name":"B","panels":[]}]}`,
		"bad ID":         `{"layouts":[{"id":"A B","name":"A","panels":[]}]}`,
		"panel twice":    `{"layouts":[{"id":"a","name":"A","panels":[{"id":"x","width":1},{"id":"x","width":2}]}]}`,
		"too wide":       `{"layouts":[{"id":"a","name":"A","panels":[{"id":"x","width":5}]}]}`,
		"no width":       `{"layouts":[{"id":"a","name":"A","panels":[{"id":"x"}]}]}`,
		"bad active":     `{"active":"preset:Nope!","layouts":[]}`,
		"too many saved": `{"layouts":[` + strings.TrimSuffix(strings.Repeat(`{"id":"a","name":"A","panels":[]},`, 21), ",") + `]}`,
	} {
		t.Run(name, func(t *testing.T) { do("PUT", "alice", body, 400) })
	}
	if doc := read("alice"); doc.Active != "l-1" || len(doc.Layouts) != 1 {
		t.Fatalf("a refused PUT changed %+v", doc)
	}

	// A preset can be open with nothing saved, and an empty list clears the saved ones.
	do("PUT", "alice", `{"active":"preset:wide","layouts":[]}`, 204)
	if doc := read("alice"); doc.Active != "preset:wide" || len(doc.Layouts) != 0 {
		t.Fatalf("cleared: %+v", doc)
	}
}
