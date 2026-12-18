package deck

import (
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/follow"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/vod"
)

var submitDB = pgtest.NewTemplate(auth.Migrate, follow.Migrate, vod.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { submitDB.Run(m) }

func TestSubmit(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	exec := func(sql string, args ...any) { t.Helper(); _, err := db.Exec(ctx, sql, args...); check(err) }
	count := func(items, submitters int) {
		t.Helper()
		var i, s int
		check(db.QueryRow(ctx, "SELECT (SELECT count(*) FROM deck_items),(SELECT count(*) FROM deck_submitters)").Scan(&i, &s))
		if i != items || s != submitters {
			t.Fatalf("items=%d submitters=%d, want %d/%d", i, s, items, submitters)
		}
	}
	user := func(name, role string) string {
		var id string
		check(db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, name+"@example.com", role).Scan(&id))
		return id
	}
	owner := user("Owner", "streamer")
	alice, bob := user("Alice", "viewer"), user("Bob", "viewer")
	submit := func(id, text string) error {
		return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			return (&Handler{}).Submit(ctx, tx, intake.Command{Channel: "owner", UserID: id, Text: text, User: "viewer"})
		})
	}
	settings := func(code int, want string) {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/internal/deck/owner/command", nil)
		r.SetPathValue("channel", "owner")
		CommandSettings(db)(w, r)
		if w.Code != code || strings.TrimSpace(w.Body.String()) != want {
			t.Fatalf("settings %d %s", w.Code, w.Body)
		}
	}
	const link = "https://example.com/story?a=1&b=2"
	settings(204, "")
	check(submit(alice, "!submit "+link))
	count(0, 0)
	exec("INSERT INTO deck_settings(channel_id,enabled,command,followers_only) VALUES($1,true,'!news',true)", owner)
	settings(200, `"!news"`)
	check(submit(alice, "!news "+link))
	count(0, 0)
	exec("INSERT INTO follows(follower_id,channel_id) VALUES($1,$2),($3,$2)", alice, owner, bob)
	check(submit(alice, "!submit "+link))
	check(submit(alice, "!newsletter "+link))
	count(0, 0)
	results := make(chan error, 2)
	go func() { results <- submit(alice, "!news https://EXAMPLE.com:443/story?utm_source=xx&b=2&a=1#top).") }()
	go func() { results <- submit(bob, "!news "+link) }()
	check(<-results)
	check(<-results)
	count(1, 2)
	var key string
	check(db.QueryRow(ctx, "SELECT normalized_url FROM deck_items").Scan(&key))
	if key != link {
		t.Fatal(key)
	}
	exec("UPDATE deck_items SET status='approved'")
	check(submit(bob, "!news "+link))
	count(1, 2)
	exec("UPDATE deck_items SET status='played'")
	check(submit(alice, "!news "+link))
	count(2, 3)
	exec("UPDATE deck_items SET submitted_at=now()-interval '30 days', status='rejected' WHERE status='pending'")
	check(Prune(ctx, db))
	check(submit(bob, "!news "+link))
	count(3, 4)
	exec("UPDATE deck_items SET rejected_at=now()-interval '7 days' WHERE status='rejected'")
	check(Prune(ctx, db))
	count(2, 3)
	exec("UPDATE deck_settings SET command='',allow_duplicates=true")
	settings(200, `""`)
	check(submit(alice, "normal chat "+link+" https://a.test https://b.test https://c.test https://d.test https://e.test"))
	count(7, 8)
	// The escaped path is longer than a PostgreSQL btree entry.
	check(submit(alice, "https://example.org/"+strings.Repeat("界", 450)))
	count(8, 9)
	exec("DELETE FROM users WHERE id=$1", owner)
	count(0, 0)
}
