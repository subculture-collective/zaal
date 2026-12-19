package reputation

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

var fixture = pgtest.NewTemplate(auth.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { fixture.Run(m) }

// Group administration has no site role in the current schema. Even a
// future session carrying that role must fail before the account lookup.
func TestNonSiteRoles(t *testing.T) {
	for _, role := range []auth.Role{"group_admin", "channel_moderator", "helper"} {
		mux := http.NewServeMux()
		Routes(mux, nil, func(*http.Request) (*auth.User, error) { return &auth.User{Role: role}, nil }, true, nil)
		for _, method := range []string{"HEAD", "GET", "POST"} {
			url := "/api/admin/reputation"
			if method != "HEAD" {
				url += "/someone?order=score"
			}
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, httptest.NewRequest(method, url, nil))
			if w.Code != 403 || w.Body.Len() != 0 {
				t.Fatalf("%s %s: %d", role, method, w.Code)
			}
		}
	}
}

func TestReview(t *testing.T) {
	db := fixture.Pool(t)
	ctx := t.Context()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	ids := map[string]string{}
	for name, role := range map[string]string{"viewer": "viewer", "owner": "streamer", "mod": "moderator", "channel": "viewer", "helper": "viewer", "admin": "admin"} {
		var id string
		if err := db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$1||'@example.org','x') RETURNING id", name, role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids[name] = id
		sum := sha256.Sum256([]byte(name))
		exec("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", sum[:], id)
	}
	exec("INSERT INTO channel_moderators VALUES($1,$2)", ids["owner"], ids["channel"])
	if ok, err := auth.CanModerate(ctx, db, ids["channel"], ids["owner"]); err != nil || !ok {
		t.Fatalf("expected active channel grant, got %v, %v", ok, err)
	}
	service, err := auth.New(db, auth.Config{PublicURL: "https://localhost", Mailer: &auth.DirMailer{Dir: t.TempDir()}})
	if err != nil {
		t.Fatal(err)
	}
	snapshot := []chat.ActiveBan{{Source: "42/1", Channel: "chat:owner.hang", At: time.Now().Add(-time.Hour), ModeratorID: ids["mod"]}}
	demote := false
	reads := 0
	active := func(_ context.Context, id string, _ time.Time) ([]chat.ActiveBan, error) {
		reads++
		if demote {
			exec("UPDATE users SET role='moderator' WHERE id=$1", ids["admin"])
		}
		if id != ids["viewer"] {
			t.Fatal(id)
		}
		return snapshot, nil
	}
	mux := http.NewServeMux()
	mux.Handle("/", service.Handler())
	Routes(mux, db, service.SessionUser, false, active)
	const path = "/api/admin/reputation/viewer"
	const confirm = `{"action":"confirm","source":"42/1"}`
	call := func(name, url, body string, want int) string {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		req := httptest.NewRequest(method, url, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: name})
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s got %d want %d", name, url, w.Code, want)
		}
		if strings.HasPrefix(url, path) && (!strings.Contains(w.Header().Get("Cache-Control"), "no-store") || want != 200 && w.Body.Len() != 0) {
			t.Fatalf("unexpected disclosure %v", w)
		}
		return w.Body.String()
	}
	call("admin", path, "", 404)
	mux = http.NewServeMux()
	mux.Handle("/", service.Handler())
	Routes(mux, db, service.SessionUser, true, active)
	call("guest", path, "", 401)
	for _, role := range []string{"viewer", "owner", "mod", "channel", "helper"} {
		call(role, path+"?order=score&search=v", "", 403)
		call(role, path, confirm, 403)
	}
	if reads != 0 {
		t.Fatal("unauthorized access reached chat")
	}
	check := func(score int, status string) {
		t.Helper()
		var r review
		if err := json.Unmarshal([]byte(call("admin", path, "", 200)), &r); err != nil {
			t.Fatal(err)
		}
		got := -1
		if r.Score != nil {
			got = *r.Score
		}
		if got != score || status != "" && (len(r.Bans) != 1 || r.Bans[0].Status != status) || status == "" && len(r.Bans) != 0 {
			t.Fatalf("score %d, review %+v", got, r)
		}
	}
	check(-1, "pending")
	call("admin", path, `{"action":"confirm","source":"fake"}`, 409)
	snapshot[0].ModeratorID = ids["admin"]
	call("admin", path, confirm, 409)
	snapshot[0].ModeratorID = ids["mod"]
	call("admin", path, confirm, 204)
	call("admin", path, confirm, 204)
	check(80, "confirmed")
	call("admin", path, `{"action":"exclude","source":"42/1"}`, 204)
	check(-1, "excluded")
	snapshot = nil
	check(-1, "")
	var count int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM reputation_audit WHERE admin_id=$1 AND account_id=$2", ids["admin"], ids["viewer"]).Scan(&count); err != nil || count != 6 {
		t.Fatal(count, err)
	}
	// Revoke while the broker is being read, then reuse the same cookie.
	demote = true
	call("admin", path, "", 403)

	call("admin", path, "", 403)
	call("admin", path, confirm, 403)
	var fields map[string]any
	if err := json.Unmarshal([]byte(call("admin", "/api/moderation/users/viewer", "", 200)), &fields); err != nil || len(fields) != 4 || fields["created_at"] == nil || fields["role"] != "viewer" || fields["name"] != "viewer" || fields["id"] != ids["viewer"] {
		t.Fatal(fields, err)
	}
	exec("UPDATE reputation_audit SET at=now()-interval '91 days' WHERE action='read'")
	if err := Prune(ctx, db); err != nil {
		t.Fatal(err)
	}
	if err := db.QueryRow(ctx, "SELECT count(*) FROM reputation_audit").Scan(&count); err != nil || count != 2 {
		t.Fatal(count, err)
	}
	exec("DELETE FROM users WHERE id=$1", ids["viewer"])
	if err := db.QueryRow(ctx, "SELECT count(*) FROM reputation_audit").Scan(&count); err != nil || count != 0 {
		t.Fatal(count, err)
	}
}
