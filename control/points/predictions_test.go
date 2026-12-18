package points

import (
	"errors"
	"net/http/httptest"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func TestPredictionBounds(t *testing.T) {
	for _, tc := range []struct {
		seconds, limit int
		options        []string
		want           bool
	}{
		{30, 1, []string{"A", "B"}, true}, {1800, 1, []string{"A", "B"}, true},
		{29, 1, []string{"A", "B"}, false}, {1801, 1, []string{"A", "B"}, false},
		{90, 0, []string{"A", "B"}, false}, {90, 1, []string{"A", " a "}, false},
		{90, 1, []string{"A"}, false}, {90, 1, []string{"A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"}, false},
	} {
		v := offer{"Winner?", tc.options, int32(tc.limit), tc.seconds}
		if v.valid() != tc.want {
			t.Errorf("%+v", tc)
		}
	}
}

func TestPredictions(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(q string, args ...any) { t.Helper(); _, err := db.Exec(ctx, q, args...); check(err) }
	owner := account(t, db, "Arena", "streamer").ID
	mod := account(t, db, "Mod", "viewer").ID
	a := account(t, db, "Alice", "viewer").ID
	b := account(t, db, "Bob", "viewer").ID
	c := account(t, db, "Carol", "viewer").ID
	exec("INSERT INTO channel_moderators VALUES($1,$2)", owner, mod)
	exec("INSERT INTO point_ledger(channel_id,user_id,amount,entry_key,reason) SELECT $1,id,100,'seed','test' FROM users", owner)
	req := httptest.NewRequest("GET", "/", nil).WithContext(ctx)
	req.SetPathValue("channel", "arena")
	read := func() *prediction { t.Helper(); v, err := currentPrediction(req, db); check(err); return v }
	command := func(actor string) {
		check(pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			return PredictCommand(ctx, tx, intake.Command{Channel: "arena", UserID: actor, Text: "/predict 30 100 Who wins? | Red | Blue | Green"})
		}))
	}
	command(a)
	if read() != nil {
		t.Fatal("viewer opened prediction")
	}
	command(mod)
	v := read()
	if v == nil || v.Seconds < 1 || v.Outcomes[0] != "Red" {
		t.Fatal(v)
	}
	action := func(actor, kind string, outcome, amount int32) error {
		return changePrediction(ctx, db, v.ID, actor, kind, outcome, amount)
	}
	refuse := func(err error, code int) {
		t.Helper()
		var problem apiError
		if !errors.As(err, &problem) || problem.status != code {
			t.Fatalf("expected %d got %v", code, err)
		}
	}
	refuse(action(a, "stake", 1, 5), 403)
	exec("UPDATE users SET birth_date=(now() AT TIME ZONE 'UTC')::date-interval '18 years'+interval '1 day'")
	refuse(action(a, "stake", 1, 5), 403)
	exec("UPDATE users SET birth_date=(now() AT TIME ZONE 'UTC')::date-interval '18 years'")
	refuse(action(owner, "stake", 1, 5), 403)
	refuse(action(mod, "stake", 1, 5), 403)
	refuse(action(a, "stake", 1, 101), 400)
	refuse(action(a, "stake", 4, 10), 400)
	race := func(fn func() error) error {
		t.Helper()
		results := make(chan error, 2)
		for range 2 {
			go func() { results <- fn() }()
		}
		x, y := <-results, <-results
		if x != nil {
			x, y = y, x
		}
		if x != nil || y == nil {
			t.Fatalf("expected one success, got %v %v", x, y)
		}
		return y
	}
	refuse(race(func() error { return action(a, "stake", 1, 10) }), 409)
	check(action(b, "stake", 1, 20))
	check(action(c, "stake", 2, 10))
	if got := read().Pools; got[0] != 30 || got[1] != 10 || got[2] != 0 {
		t.Fatal(got)
	}
	refuse(action(owner, "resolve", 1, 0), 409)
	refuse(action(a, "cancel", 0, 0), 403)
	late := account(t, db, "Late", "viewer").ID
	exec("UPDATE users SET birth_date='1990-01-01' WHERE id=$1", late)
	if err := action(late, "stake", 1, 1); !errors.Is(err, ErrInsufficient) {
		t.Fatal(err)
	}
	if read().Pools[0] != 30 {
		t.Fatal("unfunded stake entered pool")
	}
	exec("UPDATE point_predictions SET closes_at=now()")
	refuse(action(late, "stake", 1, 1), 409)
	refuse(action(owner, "resolve", 3, 0), 409)
	if err := race(func() error { return action(owner, "resolve", 1, 0) }); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal(err)
	}
	balance := func(user string, want int64) {
		t.Helper()
		n, err := Balance(ctx, db, owner, user)
		if err != nil || n != want {
			t.Fatalf("balance %d want %d %v", n, want, err)
		}
	}
	balance(a, 103)
	balance(b, 106)
	balance(c, 90)
	entries := func(want int) {
		var n int
		check(db.QueryRow(ctx, "SELECT count(*) FROM point_ledger WHERE entry_key LIKE $1", "prediction:"+v.ID+":%").Scan(&n))
		if n != want {
			t.Fatalf("ledger count %d", n)
		}
	}
	entries(5)
	command(owner)
	v = read()
	check(action(a, "stake", 1, 100))
	check(action(b, "stake", 2, 99))
	if err := race(func() error { return action(mod, "cancel", 0, 0) }); !errors.Is(err, pgx.ErrNoRows) {
		t.Fatal(err)
	}
	entries(4)
	balance(a, 103)
	balance(b, 106)
	if read() != nil {
		t.Fatal("still open")
	}
}
