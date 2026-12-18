package deck

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/deck/ai"
	"github.com/subculture-collective/zaal/control/deck/extract"
)

type model func(ai.Input) (ai.Result, error)

func (f model) Enrich(_ context.Context, in ai.Input) (ai.Result, ai.Usage, error) {
	r, err := f(in)
	return r, ai.Usage{}, err
}

func TestEnrichment(t *testing.T) {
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
	owner, admin, other := user("Host", auth.Streamer), user("Boss", auth.Admin), user("Elsewhere", auth.Streamer)
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	h.budget = &aiBudget{limit: 100}
	mux := http.NewServeMux()
	h.Routes(mux)
	var actions []string
	h.Audit = func(_ context.Context, a chat.Action) error { actions = append(actions, a.Type); return nil }
	call := func(u *auth.User, method, path, body string, status int) string {
		t.Helper()
		actor = u
		w := httptest.NewRecorder()
		req := httptest.NewRequest(method, "/api/"+path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		mux.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s %s: %d %s", method, path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	const grant = "channels/host/deck/ai"
	const consent = "me/deck/ai"
	const on = `{"enabled":true}`
	const off = `{"enabled":false}`
	const high = "https://Video.NFL.com.:8443/watch?private"
	const low = "https://fakenfl.com/nfl.com"
	const article = "article"
	text := strings.Repeat("語", ai.MaxChars)
	add := func(u *auth.User, raw, kind string) string {
		t.Helper()
		var id string
		check(db.QueryRow(ctx, `INSERT INTO deck_items(channel_id,url,normalized_url,kind,extracted_text,raw_message)
 VALUES($1,$2,$2,$3,$4,'private') RETURNING id`, u.ID, raw, kind, text+"extra").Scan(&id))
		check(h.decide(ctx, u.ID, u.Name, u, id, decision{Action: "approve", Notes: "private"}))
		return id
	}
	read := func(id string) map[string]any {
		t.Helper()
		var result map[string]any
		check(db.QueryRow(ctx, "SELECT enrichment FROM deck_items WHERE id=$1", id).Scan(&result))
		return result
	}
	fallback := func(id, risk string) {
		t.Helper()
		if got := read(id); len(got) != 1 || got["dmca_risk"] != risk {
			t.Fatalf("bad fallback: %v", got)
		}
	}
	calls := 0
	provider := model(func(in ai.Input) (ai.Result, error) {
		calls++
		if in.Text != text {
			t.Fatal("wrong provider input")
		}
		warning := false
		return ai.Result{Risk: "medium", Summary: "A bridge closed. Repairs began. Buses changed routes.", Credibility: "trade", Topics: []string{"bridge", "repairs", "buses"}, Warning: &warning}, nil
	})
	step := func(p ai.Provider, want bool) {
		t.Helper()
		found, err := h.enrichNext(ctx, p)
		check(err)
		if found != want {
			t.Fatalf("found=%v want=%v", found, want)
		}
	}
	call(nil, "GET", grant, "", 401)
	call(owner, "PUT", grant, on, 403)
	call(owner, "PUT", consent, on, 403)
	call(owner, "PUT", "me/deck", `{"ai_enabled":true}`, 400)
	call(admin, "PUT", grant, `{}`, 400)
	call(admin, "PUT", grant, `{"enabled":false,"enabled":true}`, 400)
	writer := h.Audit
	h.Audit = nil
	call(admin, "PUT", grant, on, 500)
	call(owner, "PUT", consent, on, 403)
	h.Audit = writer
	call(admin, "GET", grant, "", 200)
	call(admin, "PUT", grant, `{"monthly_budget":0,"monthly_calls":100}`, 204)
	fallback(add(owner, high, article), "high")
	call(admin, "PUT", grant, on, 204)
	if actions[len(actions)-1] != "deck_ai_grant" {
		t.Fatal(actions)
	}
	fallback(add(owner, low, article), "low")
	call(other, "PUT", consent, on, 403)
	call(owner, "PUT", consent, on, 204)
	call(owner, "PUT", "me/deck", `{"enabled":true,"command":"!read"}`, 204)
	fallback(add(other, high, article), "high")
	step(provider, false) // No retroactive or cross-channel work.
	queued := add(owner, high, article)
	call(admin, "PUT", grant, off, 204)
	if actions[len(actions)-1] != "deck_ai_revoke" {
		t.Fatal(actions)
	}
	call(admin, "PUT", grant, on, 204)
	var settings struct {
		Granted bool `json:"ai_granted"`
		Enabled bool `json:"ai_enabled"`
	}
	check(json.Unmarshal([]byte(call(owner, "GET", "me/deck", "", 200)), &settings))
	if !settings.Granted || settings.Enabled {
		t.Fatal(settings)
	}
	call(owner, "PUT", consent, on, 204)
	step(provider, false)
	fallback(queued, "high")
	add(owner, high, article)
	call(owner, "PUT", consent, off, 204)
	call(owner, "PUT", consent, on, 204)
	step(provider, false)
	// A stale job still has to pass both checks at dispatch.
	add(owner, low, article)
	exec("UPDATE channel_ai SET enabled=false")
	step(provider, true)
	exec("UPDATE channel_ai SET enabled=true")
	add(owner, low, article)
	exec("UPDATE deck_settings SET ai_enabled=false")
	step(provider, true)
	call(owner, "PUT", consent, on, 204)
	empty := add(owner, high, article)
	exec("UPDATE deck_items SET extracted_text=NULL WHERE id=$1", empty)
	step(provider, true)
	fallback(empty, "high")
	if usage, err := h.spend(ctx, db, owner.ID); err != nil || usage.TotalCalls != 0 || calls != 0 {
		t.Fatalf("sent or charged without permission or text: %+v %v", usage, err)
	}
	id := add(owner, high, "link")
	step(provider, false)
	_, err := h.readNext(ctx, func(context.Context, string) (extract.Metadata, error) {
		return extract.Metadata{Kind: article, Text: text + "extra"}, nil
	})
	check(err)
	events := 0
	h.Publish = func(feed, kind, value string) {
		if kind != "deck.changed" || value != "" || read(id)["summary"] == nil {
			t.Fatal("event before commit or leaked payload")
		}
		events++
	}
	step(provider, true)
	step(provider, false)
	got := read(id)
	if len(got) != 5 || got["dmca_risk"] != "high" || got["content_warning"] != false || got["credibility"] != "trade" || len(got["topics"].([]any)) != 3 || events != 2 || calls != 1 {
		t.Fatal(got, events, calls)
	}
	h.Publish = nil
	id = add(owner, low, article)
	step(provider, true)
	if read(id)["dmca_risk"] != "medium" {
		t.Fatal("lost model rating")
	}
	id = add(owner, high, article)
	step(model(func(ai.Input) (ai.Result, error) { return ai.Result{}, errors.New("refused") }), true)
	fallback(id, "high")
	id = add(owner, high, article)
	step(nil, true)
	fallback(id, "high")
	id = add(owner, low, article)
	step(model(func(in ai.Input) (ai.Result, error) {
		call(admin, "PUT", grant, off, 204)
		return provider(in)
	}), true)
	fallback(id, "low")
	// Two successes, one refusal and one revoked in flight. No charge
	// for the nil provider or the stale and cancelled items above.
	if usage, err := h.spend(ctx, db, owner.ID); err != nil || usage.Calls != 4 || usage.TotalCalls != 4 || usage.enabled {
		t.Fatalf("wrong usage after revocation: %+v %v", usage, err)
	}
	exec("DELETE FROM users WHERE id=$1", owner.ID)
	var n int
	check(db.QueryRow(ctx, "SELECT count(*) FROM channel_ai").Scan(&n))
	if n != 0 {
		t.Fatal("channel grant survived deletion")
	}
}
