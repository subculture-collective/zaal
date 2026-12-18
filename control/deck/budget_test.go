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
)

const fixtures = `{"fixture":{"input":500,"output":2000},"local":{"input":0,"output":0}}`

func TestBudgetConfig(t *testing.T) {
	h := &Handler{}
	t.Setenv("AI_MODEL", "fixture")
	t.Setenv("AI_MONTHLY_BUDGET", "121")
	for _, bad := range []string{"", "{", "null", "{}", `{"other":{"input":0,"output":0}}`,
		`{"fixture":{"input":0}}`, `{"fixture":{"input":0,"output":null}}`,
		`{"fixture":{"input":-1,"output":0}}`, `{"fixture":{"input":1,"output":0,"extra":1}}`,
		`{"fixture":{"input":1,"input":0,"output":0}}`, `{"fixture":{"input":0,"output":2147483648}}`} {
		t.Setenv("AI_PRICES", bad)
		if h.ConfigureBudget() || h.budget != nil {
			t.Errorf("accepted %s", bad)
		}
	}
	t.Setenv("AI_PRICES", fixtures)
	for model, key := range map[string]string{"fixture": "AI_MONTHLY_BUDGET", "local": "AI_MONTHLY_CALLS"} {
		t.Setenv("AI_MODEL", model)
		for _, bad := range []string{"", "-1", "0.5", "9007199254740992"} {
			t.Setenv(key, bad)
			if h.ConfigureBudget() || h.budget != nil {
				t.Errorf("accepted %s=%s", key, bad)
			}
		}
		t.Setenv(key, "0")
		if !h.ConfigureBudget() || h.budget.limit != 0 || h.budget.paid() != (model == "fixture") {
			t.Fatal("wrong model or limit")
		}
	}
}

type usageFixture func() (ai.Usage, error)

func (f usageFixture) Enrich(context.Context, ai.Input) (ai.Result, ai.Usage, error) {
	u, err := f()
	return ai.Result{Summary: "A bridge closed. Repairs began. Buses changed routes."}, u, err
}

func TestMonthlyBudget(t *testing.T) {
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
	a, b, admin := user("Alpha", auth.Streamer), user("Beta", auth.Streamer), user("Boss", auth.Admin)
	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	mux := http.NewServeMux()
	h.Routes(mux)
	request := func(u *auth.User, path, body string, want int) string {
		t.Helper()
		actor = u
		method := "GET"
		if body != "" {
			method = "PUT"
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/"+path, strings.NewReader(body)))
		if w.Code != want {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return w.Body.String()
	}
	const grant = "channels/Alpha/deck/ai"
	const limits = `{"monthly_budget":121,"monthly_calls":1}`
	const optIn = `{"enabled":true}`
	request(a, grant, "", 403)
	request(a, grant, limits, 403)
	request(a, "me/deck/ai", limits, 400)
	for _, bad := range []string{`{"monthly_budget":2}`, `{"monthly_calls":1,"monthly_budget":-2}`, `{"enabled":true,"monthly_budget":1,"monthly_calls":1}`} {
		request(admin, grant, bad, 400)
	}
	request(admin, grant, limits, 500)
	var action string
	h.Audit = func(_ context.Context, v chat.Action) error { action = v.Type; return nil }
	for _, u := range []*auth.User{a, b} {
		path := "channels/" + u.Name + "/deck/ai"
		request(admin, path, limits, 204)
		if action != "deck_ai_budget" {
			t.Fatal(action)
		}
		request(u, "me/deck/ai", optIn, 403)
		request(admin, path, optIn, 204)
		request(u, "me/deck/ai", optIn, 204)
	}
	add := func(u *auth.User) {
		exec(`INSERT INTO deck_items(channel_id,url,normalized_url,kind,status,extracted_text,enrichment,ai_pending)
 VALUES($1,'https://example.org','https://example.org','article','approved','fixture','{"dmca_risk":"low"}',true)`, u.ID)
	}
	read := func() spend {
		var reply struct{ Usage spend }
		check(json.Unmarshal([]byte(request(admin, grant, "", 200)), &reply))
		return reply.Usage
	}
	step := func(p ai.Provider, found bool) {
		t.Helper()
		ok, err := h.enrichNext(ctx, p)
		check(err)
		if ok != found {
			t.Fatalf("found %t, want %t", ok, found)
		}
	}
	blocked := usageFixture(func() (ai.Usage, error) { t.Fatal("unexpected dispatch"); return ai.Usage{}, nil })
	add(a)
	step(blocked, true) // No config.
	t.Setenv("AI_PRICES", fixtures)
	t.Setenv("AI_MONTHLY_BUDGET", "242")
	t.Setenv("AI_MODEL", "fixture")
	if !h.ConfigureBudget() {
		t.Fatal("missing config")
	}
	if s := read(); s.Calls != 0 || s.TotalCalls != 0 || s.Pause != "" {
		t.Fatal(s)
	}

	// The first worker is waiting on the provider. A second worker must
	// leave the other channel's job queued until the first bill arrives.
	add(a)
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	usage := ai.Usage{InputTokens: 73, OutputTokens: 42}
	go func() {
		_, err := h.enrichNext(ctx, usageFixture(func() (ai.Usage, error) {
			close(started)
			<-release
			return usage, errors.New("refusal")
		}))
		done <- err
	}()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("no dispatch: %v", err)
	}
	add(b)
	step(blocked, false)
	close(release)
	check(<-done)
	if s := read(); s.Calls != 1 || s.Input != 73 || s.Output != 42 || s.Cost != 121 || s.TotalCost != 121 || !strings.Contains(s.Pause, "channel") {
		t.Fatal(s)
	}
	deck := request(a, "channels/Alpha/deck", "", 200)
	if !strings.Contains(deck, "channel reached") || strings.Contains(deck, "cost_micros") || strings.Contains(deck, "summary") {
		t.Fatal(deck)
	}
	ok := usageFixture(func() (ai.Usage, error) { return usage, nil })
	step(ok, true)
	add(a)
	step(blocked, true)
	if s := read(); s.TotalCalls != 2 || s.TotalCost != 242 || !strings.Contains(s.Pause, "platform") {
		t.Fatal(s)
	}

	// Move both ledgers back one month. No reset job or re-grant.
	offset := 0
	roll := func() {
		offset++
		exec("UPDATE ai_usage SET month=month-make_interval(months=>$1) WHERE month="+utcMonth, offset)
		exec("UPDATE ai_platform_usage SET month=month-make_interval(months=>$1) WHERE month="+utcMonth, offset)
	}
	roll()
	if s := read(); s.Cost != 0 || s.TotalCalls != 0 || s.Pause != "" {
		t.Fatal(s)
	}
	add(a)
	step(ok, true)
	add(a)
	step(blocked, true)
	if s := read(); s.TotalCalls != 1 || !strings.Contains(s.Pause, "channel") {
		t.Fatal(s)
	}
	add(b)
	step(usageFixture(func() (ai.Usage, error) { return ai.Usage{}, errors.New("timeout") }), true)
	add(b)
	step(blocked, true)
	if s := read(); s.TotalCalls != 2 || !strings.Contains(s.Pause, "missing") {
		t.Fatal(s)
	}

	t.Setenv("AI_MODEL", "local")
	t.Setenv("AI_MONTHLY_CALLS", "2")
	if !h.ConfigureBudget() {
		t.Fatal("missing local config")
	}
	roll()
	add(a)
	step(ok, true)
	add(a)
	step(blocked, true)
	if s := read(); s.TotalCalls != 1 || s.Cost != 0 || s.Input != 73 || !strings.Contains(s.Pause, "channel reached its monthly AI call limit") {
		t.Fatal(s)
	}
	// The last free slot is already counted while the model runs.
	request(admin, grant, `{"monthly_budget":0,"monthly_calls":10}`, 204)
	add(b)
	step(usageFixture(func() (ai.Usage, error) {
		add(a)
		step(blocked, true)
		return ai.Usage{}, errors.New("timeout")
	}), true)
	add(a)
	step(blocked, true)
	if s := read(); s.TotalCalls != 2 || s.TotalCost != 0 || !strings.Contains(s.Pause, "platform reached its monthly AI call limit") {
		t.Fatal(s)
	}
	exec("DELETE FROM users WHERE id=$1", b.ID)
	if s := read(); s.TotalCalls != 2 {
		t.Fatal("deletion restored platform budget")
	}
}
