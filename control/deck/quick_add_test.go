package deck

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
)

func TestQuickAdd(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	user := func(name string) *auth.User {
		u := &auth.User{Name: name, Role: auth.Streamer}
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,'streamer','x') RETURNING id", name, name+"@example.com").Scan(&u.ID))
		return u
	}
	host, other := user("Host"), user("Other")
	shelf := func(u *auth.User) string {
		var id string
		check(db.QueryRow(ctx, "INSERT INTO deck_shelves(channel_id,name) VALUES($1,'News') RETURNING id", u.ID).Scan(&id))
		return id
	}
	mine, theirs := shelf(host), shelf(other)
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	audits, events := 0, 0
	h.Audit = func(_ context.Context, a chat.Action) error {
		if a.Type != "deck_approve" || a.ModeratorID != actor.ID {
			t.Fatal("wrong approval audit")
		}
		audits++
		return nil
	}
	h.Publish = func(feed, kind, value string) {
		if kind != "deck.changed" {
			t.Fatal("wrong event")
		}
		events++
	}
	mux := http.NewServeMux()
	h.Routes(mux)
	call := func(method, path, token, body string, want int) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, quickPath+path, strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		if token != "" {
			r.AddCookie(&http.Cookie{Name: quickCookie, Value: token})
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Header().Get("Cache-Control") != "no-store" || want != 0 && w.Code != want {
			t.Errorf("%s %s: got %d, want %d with no-store", method, path, w.Code, want)
		}
		return w
	}
	issue := func() string {
		w := call("POST", "", "", "", 200)
		var result struct{ Token string }
		check(json.Unmarshal(w.Body.Bytes(), &result))
		cookies := w.Result().Cookies()
		if !strings.HasPrefix(result.Token, "zq_") || len(result.Token) != 46 || len(cookies) != 1 ||
			cookies[0].Value != result.Token || !cookies[0].HttpOnly || !cookies[0].Secure ||
			cookies[0].SameSite != http.SameSiteStrictMode || cookies[0].Path != quickPath {
			t.Fatal("bad token or cookie scope")
		}
		var digest []byte
		check(db.QueryRow(ctx, "SELECT token_hash FROM deck_quick_add WHERE channel_id=$1", actor.ID).Scan(&digest))
		sum := sha256.Sum256([]byte(result.Token))
		if !bytes.Equal(digest, sum[:]) {
			t.Fatal("token digest mismatch")
		}
		return result.Token
	}
	call("POST", "", "", "", 401)
	actor = &auth.User{Role: auth.Viewer}
	call("POST", "", "", "", 403)
	actor = host
	crossSite := httptest.NewRequest("POST", quickPath, nil)
	crossSite.Header.Set("Sec-Fetch-Site", "cross-site")
	denied := httptest.NewRecorder()
	mux.ServeHTTP(denied, crossSite)
	if denied.Code != 403 {
		t.Fatal("cross-site token creation allowed")
	}
	old, token := issue(), issue()
	status := call("GET", "", token, "", 200)
	if strings.Contains(status.Body.String(), "zq_") || status.Header().Get("Set-Cookie") != "" {
		t.Fatal("token disclosed twice")
	}
	const link = `{"channel":"Host","url":"https://example.invalid/news"}`
	const save = `{"channel":"Host","url":"https://example.invalid/news","shelf":"%s"}`
	call("POST", "/add", "", link, 403)
	call("POST", "/add", old, link, 403)
	actor = other
	call("POST", "/add", token, strings.Replace(link, "Host", "Other", 1), 403)
	actor = host
	call("POST", "/add", token, fmt.Sprintf(save, theirs), 404)
	call("POST", "/add", token, strings.Replace(link, "https://", "https://user:pass@", 1), 400)
	call("POST", "/add", token, link, 204)
	call("POST", "/add", token, strings.Replace(link, "news", "news?utm_source=test", 1), 409)
	if audits != 1 || events != 2 {
		t.Fatal("missing approval audit or notifications")
	}

	// One deck link and 19 free slots shared with shelves, even under contention.
	codes := make(chan int, 24)
	for range cap(codes) {
		go func() { codes <- call("POST", "/add", token, fmt.Sprintf(save, mine), 0).Code }()
	}
	counts := map[int]int{}
	for range cap(codes) {
		counts[<-codes]++
	}
	if counts[204] != 19 || counts[429] != 5 {
		t.Fatalf("concurrent adds: %v", counts)
	}
	var approved, saved int
	check(db.QueryRow(ctx, `SELECT (SELECT count(*) FROM deck_items WHERE status='approved' AND kind='link' AND approver_id=$1),
 (SELECT count(*) FROM deck_shelf_items WHERE shelf_id=$2)`, host.ID, mine).Scan(&approved, &saved))
	if approved != 1 || saved != 19 {
		t.Fatalf("approved=%d saved=%d", approved, saved)
	}

	call("DELETE", "", token, "", 204)
	call("POST", "/add", token, link, 403)
	token = issue()
	call("POST", "/add", token, link, 429)
	actor = other
	call("POST", "/add", issue(), strings.Replace(link, "Host", "Other", 1), 204)
	actor = host
	_, err := db.Exec(ctx, "UPDATE deck_quick_add SET additions[20]=now()-interval '61 seconds' WHERE channel_id=$1", host.ID)
	check(err)
	call("POST", "/add", token, fmt.Sprintf(save, mine), 204)
	call("POST", "/add", token, link, 429)
}
