package cliproom

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func TestWindow(t *testing.T) {
	ctx := t.Context()
	db := testDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	owner := &auth.User{Role: auth.Streamer}
	fan := &auth.User{Role: auth.Viewer}
	for name, u := range map[string]*auth.User{"Owner": owner, "Viewer": fan} {
		check(db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$3,'x') RETURNING id", name, u.Role, name+"@example.com").Scan(&u.ID))
	}
	mux := http.NewServeMux()
	var actor *auth.User
	Routes(mux, db, func(*http.Request) (*auth.User, error) { return actor, nil }, nil, nil, nil)
	desk := func(body string, status int) window {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "PUT"
		}
		res := httptest.NewRecorder()
		mux.ServeHTTP(res, httptest.NewRequest(method, "/api/me/cliproom", strings.NewReader(body)))
		if res.Code != status {
			t.Fatalf("%s: %d %s", body, res.Code, res.Body)
		}
		var w window
		if status == 200 {
			check(json.Unmarshal(res.Body.Bytes(), &w))
		}
		return w
	}
	send := func(u *auth.User, at time.Time, text, want string) {
		t.Helper()
		var got string
		check(pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			var err error
			c := intake.Command{Channel: "owner", UserID: u.ID, Text: text, ReceivedAtMS: at.UnixMilli()}
			if strings.HasPrefix(text, "!room ") {
				got, err = controlRoom(ctx, tx, c)
			} else {
				got, err = submit(ctx, tx, site, c)
			}
			return err
		}))
		if !strings.Contains(got, want) {
			t.Fatalf("%s: got %q, want %q", text, got, want)
		}
	}
	desk("", 401)
	actor = fan
	desk(`{"open":true}`, 403)
	actor = owner
	desk(`{"open":true,"ends_at":"2001-01-01T00:00:00Z"}`, 400)
	desk(`{"open":true,"channel":"other"}`, 400)
	send(fan, time.Now(), "!room open", "only the channel owner")
	send(owner, time.Now(), "!room open -1m", "use !room")
	if w := desk("", 200); w != (window{}) {
		t.Fatal(w)
	}
	const link = "!clip https://clips.twitch.tv/"
	before := time.Now().Add(-time.Minute)
	end := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	w := desk(`{"open":true,"automatic":true,"ends_at":"`+end.Format(time.RFC3339)+`"}`, 200)
	if !w.Open || !w.Automatic || w.EndsAt == nil || !w.EndsAt.Equal(end) {
		t.Fatal(w)
	}
	send(fan, before, link+"Held", "room is closed")
	send(fan, time.Now(), link+"First", "queued your")
	send(owner, time.Now(), "!room close", "room closed")
	send(fan, time.Now(), link+"First", "room is closed")
	send(owner, time.Now(), "!room open 30m", "room open")
	w = desk("", 200)
	if !w.Open || !w.Automatic || w.EndsAt == nil || time.Until(*w.EndsAt) < 29*time.Minute {
		t.Fatal(w)
	}
	// Move the deadline past without a worker or another command.
	_, err := db.Exec(ctx, "UPDATE cliproom_windows SET ends_at=now()-interval '1 second'")
	check(err)
	if w := desk("", 200); w.Open || w.EndsAt != nil {
		t.Fatal(w)
	}
	send(owner, time.Now(), link+"Second", "room is closed")
	send(owner, time.Now(), "!room open manual", "room open")
	send(owner, time.Now(), link+"Second", "queued your")
	if w := desk(`{"open":false}`, 200); w.Open {
		t.Fatal(w)
	}
	send(fan, time.Now(), "!clip invalid", "room is closed")
	var approvals []bool
	check(db.QueryRow(ctx, "SELECT array_agg(approved ORDER BY id) FROM cliproom_items").Scan(&approvals))
	if len(approvals) != 2 || !approvals[0] || approvals[1] {
		t.Fatal(approvals)
	}
}
