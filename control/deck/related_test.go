package deck

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
)

type searchFunc func(context.Context, string) ([]Hit, error)

func (f searchFunc) Search(ctx context.Context, q string) ([]Hit, error) { return f(ctx, q) }

func TestRelated(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	add := func(name string) (*auth.User, string) {
		t.Helper()
		u := &auth.User{Name: name, Role: auth.Streamer}
		if err := db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,'streamer','x') RETURNING id", name, name+"@example.com").Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		var id string
		if err := db.QueryRow(ctx, `INSERT INTO deck_items(channel_id,url,normalized_url,status,kind,title,title_override,extracted_text)
 VALUES($1,'https://one.com/story','https://one.com/story','approved','article','Bridge: !news & repairs','Private','Private') RETURNING id`, u.ID).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return u, id
	}
	owner, id := add("Host")
	other, second := add("Other")
	actor := owner
	var calls []time.Time
	var search searchFunc
	handler := func() *http.ServeMux {
		h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
		h.Search = searchFunc(func(ctx context.Context, q string) ([]Hit, error) {
			if q != "Bridge news repairs" {
				t.Fatalf("wrong query %q", q)
			}
			calls = append(calls, time.Now())
			return search(ctx, q)
		})
		mux := http.NewServeMux()
		h.Routes(mux)
		return mux
	}
	first, replica := handler(), handler()
	request := func(mux *http.ServeMux, channel, item string, want int) string {
		t.Helper()
		method, path := "GET", "/api/channels/"+channel+"/deck"
		if item != "" {
			method, path = "POST", path+"/"+item+"/related"
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, path, strings.NewReader("private")))
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s: %d, want %d: %s", path, w.Code, want, w.Body)
		}
		return w.Body.String()
	}
	if strings.Contains(request(first, "Host", "", 200), "can_search") {
		t.Fatal("off by default")
	}
	request(first, "Host", id, 404)
	exec("INSERT INTO channel_ai(channel_id,enabled) SELECT id,true FROM users")
	request(first, "Host", id, 404)
	exec("INSERT INTO deck_settings(channel_id,ai_enabled) SELECT id,true FROM users")
	exec("UPDATE channel_ai SET enabled=false WHERE channel_id=$1", owner.ID)
	request(first, "Host", id, 404)
	exec("UPDATE channel_ai SET enabled=true")
	request(first, "Host", second, 404)
	actor = other
	request(first, "Host", id, 403)
	actor = owner
	for _, change := range []string{"status='pending'", "status='played'", "status='approved',kind='video'", "kind='article',title=''"} {
		exec("UPDATE deck_items SET "+change+" WHERE id=$1", id)
		request(first, "Host", id, 404)
	}
	exec("UPDATE deck_items SET title='Bridge: !news & repairs' WHERE id=$1", id)
	if len(calls) != 0 || !strings.Contains(request(first, "Host", "", 200), `"can_search":true`) {
		t.Fatal("eligibility")
	}
	unconfigured := http.NewServeMux()
	New(db, func(*http.Request) (*auth.User, error) { return actor, nil }).Routes(unconfigured)
	if strings.Contains(request(unconfigured, "Host", "", 200), "can_search") {
		t.Fatal("off until the operator configures search")
	}
	request(unconfigured, "Host", id, 404)

	search = func(context.Context, string) ([]Hit, error) {
		request(replica, "Host", id, 429)
		return []Hit{{"Another view", "https://two.com/news"}}, nil
	}
	result := request(first, "Host", id, 200)
	if !strings.Contains(result, "Another view") || request(replica, "Host", id, 200) != result {
		t.Fatal("missing cached result")
	}
	var ttl float64
	if err := db.QueryRow(ctx, "SELECT extract(epoch FROM expires_at-now()) FROM deck_reports WHERE item_id=$1", id).Scan(&ttl); err != nil || ttl > 86400 || ttl < 86390 {
		t.Fatalf("ttl=%v err=%v", ttl, err)
	}
	exec("UPDATE deck_settings SET ai_enabled=false WHERE channel_id=$1", owner.ID)
	request(replica, "Host", id, 404)
	exec("UPDATE deck_settings SET ai_enabled=true")
	exec("UPDATE channel_ai SET enabled=false WHERE channel_id=$1", owner.ID)
	request(first, "Host", id, 404)
	exec("UPDATE channel_ai SET enabled=true")
	actor = other
	request(replica, "Other", second, 429)
	time.Sleep(time.Second)
	search = func(context.Context, string) ([]Hit, error) { return []Hit{}, nil }
	request(replica, "Other", second, 200)
	request(first, "Other", second, 200)
	if len(calls) != 2 || calls[1].Sub(calls[0]) < time.Second {
		t.Fatal("cache or platform pacing failed", calls)
	}
	actor = owner
	exec("UPDATE deck_reports SET expires_at=now() WHERE item_id=$1", id)
	exec("UPDATE deck_search_gate SET available_at=now()")
	search = func(context.Context, string) ([]Hit, error) { return nil, errors.New("private") }
	if strings.Contains(request(first, "Host", id, 502), "private") {
		t.Fatal("provider detail leaked")
	}
	request(replica, "Host", id, 429)
	exec("UPDATE deck_search_gate SET available_at=now()")
	search = func(context.Context, string) ([]Hit, error) {
		exec("UPDATE channel_ai SET enabled=false")
		return []Hit{{"Too late", "https://three.com"}}, nil
	}
	request(first, "Host", id, 404)
	if err := Prune(ctx, db); err != nil {
		t.Fatal(err)
	}
	var remaining string
	if err := db.QueryRow(ctx, "SELECT item_id FROM deck_reports").Scan(&remaining); err != nil || remaining != second {
		t.Fatal("expected only the unexpired result", err)
	}
	exec("DELETE FROM users WHERE id=$1", other.ID)
	var count int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM deck_reports").Scan(&count); err != nil || count != 0 {
		t.Fatal("channel deletion left reports behind", err)
	}
}
