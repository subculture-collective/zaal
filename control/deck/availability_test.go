package deck

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

func TestAvailability(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(sql string, args ...any) { t.Helper(); _, err := db.Exec(ctx, sql, args...); check(err) }
	user := func(name string, role auth.Role) *auth.User {
		u := &auth.User{Name: name, Role: role}
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, name+"@example.com", role).Scan(&u.ID))
		return u
	}
	owner, other := user("Owner", auth.Streamer), user("Other", auth.Streamer)
	helper, mod := user("Helper", auth.Viewer), user("Mod", auth.Viewer)
	staff, admin := user("Staff", auth.Moderator), user("Admin", auth.Admin)
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	mux := http.NewServeMux()
	h.Routes(mux)
	const deck = "/api/channels/owner/deck"
	const board = deck + "/availability"
	const green = `{"status":"green","note":"on duty"}`
	call := func(method, path, body string, want int) string {
		t.Helper()
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		mux.ServeHTTP(w, req)
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, w.Code, want, w.Body)
		}
		return w.Body.String()
	}
	empty := func() {
		t.Helper()
		if got := strings.TrimSpace(call("GET", board, "", 200)); got != "[]" {
			t.Fatal(got)
		}
	}
	call("GET", board, "", 401)
	actor = helper
	call("GET", board, "", 403)
	call("PUT", board, green, 403)
	exec("INSERT INTO channel_moderators VALUES($1,$2)", owner.ID, mod.ID)
	exec("INSERT INTO deck_helpers VALUES($1,$2,true,false,false)", owner.ID, helper.ID)
	for _, member := range []*auth.User{helper, mod, staff} {
		actor = member
		empty()
		call("GET", deck, "", 403)
		call("POST", deck+"/token", "", 403)
		call("GET", "/api/me/deck", "", 403)
	}
	actor = owner
	for _, body := range []string{
		`{"status":"blue"}`, green + green,
		`{"name":"Mod","status":"red"}`,
		`{"status":"red","note":"\u0000"}`,
		`{"status":"red","note":"` + strings.Repeat("é", 201) + `"}`,
	} {
		call("PUT", board, body, 400)
	}
	call("PUT", board, green, 204)
	actor = other
	call("GET", board, "", 403)
	if strings.Contains(call("GET", "/api/channels/other/deck/availability", "", 200), "on duty") {
		t.Fatal("cross-channel note")
	}
	actor = helper
	call("PUT", board, `{"status":"yellow","note":"busy"}`, 204)
	call("PUT", board, `{"status":"red","note":"away"}`, 204)
	actor = admin
	var entries []struct {
		Name, Status, Note string
		Remaining          int `json:"remaining_ms"`
	}
	check(json.Unmarshal([]byte(call("GET", board, "", 200)), &entries))
	if len(entries) != 2 || entries[0].Name != "Helper" || entries[0].Status != "red" || entries[0].Note != "away" ||
		entries[1].Name != "Owner" || entries[1].Note != "on duty" ||
		entries[1].Remaining <= 21_590_000 || entries[1].Remaining > 21_600_000 {
		t.Fatal(entries)
	}
	exec("DELETE FROM deck_helpers")
	actor = helper
	call("GET", board, "", 403)
	call("PUT", board, green, 403)
	actor = mod
	if strings.Contains(call("GET", board, "", 200), "away") {
		t.Fatal("former helper still listed")
	}
	call("PUT", board, green, 204)
	exec("DELETE FROM channel_moderators")
	call("GET", board, "", 403)
	call("PUT", board, green, 403)
	actor = staff
	exec("UPDATE deck_availability SET expires_at=now()")
	empty()
	check(Prune(ctx, db))
	var count int
	check(db.QueryRow(ctx, "SELECT count(*) FROM deck_availability").Scan(&count))
	if count != 0 {
		t.Fatal("expired notes retained")
	}
	call("PUT", board, green, 204)
	exec("UPDATE users SET role='viewer' WHERE id=$1", staff.ID)
	call("GET", board, "", 403)
	actor = owner
	empty()
	for _, grant := range []string{"false,true,false", "false,false,true"} {
		exec("INSERT INTO deck_helpers VALUES($1,$2,"+grant+")", owner.ID, helper.ID)
		actor = helper
		call("PUT", board, green, 204)
		call("GET", board, "", 200)
		exec("DELETE FROM deck_helpers")
	}
	exec("DELETE FROM users WHERE id=$1", owner.ID)
	check(db.QueryRow(ctx, "SELECT count(*) FROM deck_availability").Scan(&count))
	if count != 0 {
		t.Fatal("channel deletion left availability behind")
	}
}
