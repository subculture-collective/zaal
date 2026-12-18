package safety

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

func TestFlagsAndLinks(t *testing.T) {
	db := fixture.Pool(t)
	ctx := t.Context()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	check := func(sql string, args ...any) {
		t.Helper()
		var ok bool
		if err := db.QueryRow(ctx, sql, args...).Scan(&ok); err != nil || !ok {
			t.Fatalf("check failed: %s (%v)", sql, err)
		}
	}
	ids := map[string]string{}
	for name, role := range map[string]string{"host": "streamer", "other": "streamer", "mod": "viewer", "bob": "viewer", "staff": "moderator"} {
		var id string
		if err := db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$1||'@example.org','x') RETURNING id", name, role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids[name] = id
	}
	exec("INSERT INTO channel_moderators VALUES($1,$2)", ids["host"], ids["mod"])
	exec(`INSERT INTO safety_messages(id,channel_id,user_id,sent_at,body,matched) VALUES
 ('a',$1,$2,now(),'first text','{held}'),('b',$1,$2,now(),'second text','{new}'),
 ('c',$1,$3,now(),'another viewer','{new}'),('d',$4,$2,now(),'another room','{new}'),
 ('e',$1,$2,now()-interval '31 days','aged out','{new}')`, ids["host"], ids["bob"], ids["mod"], ids["other"])
	exec("INSERT INTO safety_actions VALUES('a',now(),'mod','approve')")
	mux := http.NewServeMux()
	Routes(mux, db, func(r *http.Request) (*auth.User, error) {
		id := ids[r.Header.Get("Actor")]
		if id == "" {
			return nil, nil
		}
		return &auth.User{ID: id}, nil
	})
	request := func(actor, path string, body any, want int) string {
		t.Helper()
		b, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest("POST", path, bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Actor", actor)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, req)
		if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s got %d, want %d with no-store", actor, path, w.Code, want)
		}
		return w.Body.String()
	}
	post := func(actor, channel string, c change, want int) string {
		t.Helper()
		b := request(actor, "/api/channels/"+channel+"/watch", c, want)
		if want != 201 {
			return ""
		}
		var reply struct{ Token string }
		if json.Unmarshal([]byte(b), &reply) != nil || !strings.HasPrefix(reply.Token, tokenPrefix) {
			t.Fatal("missing token")
		}
		raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(reply.Token, tokenPrefix))
		if err != nil || len(raw) != 32 {
			t.Fatal("wrong token length")
		}
		sum := sha256.Sum256([]byte(reply.Token))
		check("SELECT count(*)=1 FROM safety_shares WHERE token_hash=$1 AND expires_at BETWEEN now()+interval '719 hours' AND now()+interval '720 hours'", sum[:])
		return reply.Token
	}
	read := func(token string, want int) string {
		t.Helper()
		b := request("", "/api/safety/read", map[string]string{"token": token}, want)
		for _, private := range []string{"another room", "another viewer", "aged out", "later text", "held", "approve", "context", "private", "author", "moderator", "matched", "token", "label", tokenPrefix, ids["bob"], ids["host"]} {
			if strings.Contains(b, private) {
				t.Fatal("private information in read response")
			}
		}
		return b
	}
	c := change{Action: "flag", Category: "spam", Messages: []string{"a", "b"}, Context: strings.Repeat("界", 4000)}
	post("", "host", c, 401)
	post("bob", "host", c, 403)
	post("mod", "other", c, 403)
	for _, bad := range [][]string{nil, {"a", "a"}, {"a", "c"}, {"a", "d"}, {"e"}, {"missing"}} {
		wrong := c
		wrong.Messages = bad
		post("mod", "host", wrong, 400)
	}
	post("mod", "host", change{Action: "flag", Messages: c.Messages, Category: "unknown"}, 400)
	c.Context += "x"
	post("mod", "host", c, 400)
	c.Context = strings.TrimSuffix(c.Context, "x")
	post("mod", "host", c, 204)
	check("SELECT char_length(context)=4000 AND expires_at BETWEEN now()+interval '2159 hours' AND now()+interval '2160 hours' FROM chatter_flags")
	exec("UPDATE chatter_flags SET expires_at=now()+interval '1 hour'")
	renew := change{Action: "renew", ID: 1}
	post("other", "other", renew, 400)
	post("staff", "host", renew, 204)
	check("SELECT expires_at>now()+interval '2159 hours' FROM chatter_flags")
	link := change{Action: "messages", Label: "private label", Days: 30, Messages: []string{"a"}}
	for _, days := range []int{0, -1, 31} {
		bad := link
		bad.Days = days
		post("mod", "host", bad, 400)
	}
	post("bob", "host", link, 403)
	post("mod", "host", change{Action: "messages", Days: 1, Messages: link.Messages, Label: "  "}, 400)
	post("mod", "host", change{Action: "messages", Days: 1, Messages: []string{"d"}, Label: "bad"}, 400)
	one := post("mod", "host", link, 201)
	link.Action = "record"
	all := post("host", "host", link, 201)
	if one == all {
		t.Fatal("reused token")
	}
	p, err := list(ctx, db, ids["host"])
	if err != nil || strings.Contains(string(p.Shares), tokenPrefix) || !strings.Contains(string(p.Shares), "private label") || !strings.Contains(string(p.Flags), "second text") {
		t.Fatal("bad moderator listing", err)
	}
	exec(`INSERT INTO safety_messages(id,channel_id,user_id,sent_at,body,matched) VALUES ('later',$1,$2,now(),'later text','{new}')`, ids["host"], ids["bob"])
	post("mod", "host", change{Action: "flag", Category: "hate", Messages: []string{"a"}, Context: "private"}, 204)
	read(one+"x", 404)
	if b := read(one, 200); !strings.Contains(b, "first text") || strings.Contains(b, "second text") || strings.Contains(b, "spam") {
		t.Fatal("wrong message scope")
	}
	if b := read(all, 200); !strings.Contains(b, "second text") || !strings.Contains(b, "spam") || strings.Contains(b, "hate") {
		t.Fatal("wrong record scope")
	}
	revoke := change{Action: "revoke", ID: 1}
	post("other", "other", revoke, 400)
	exec("DELETE FROM channel_moderators")
	post("mod", "host", revoke, 403)
	post("host", "host", revoke, 204)
	read(one, 404)
	post("host", "host", change{Action: "withdraw", ID: 1}, 204)
	post("host", "host", renew, 400)
	if strings.Contains(read(all, 200), "spam") {
		t.Fatal("withdrawn flag still shared")
	}
	exec("UPDATE safety_shares SET expires_at=now()")
	read(all, 404)
	exec("UPDATE safety_messages SET sent_at=now()-interval '45 days' WHERE id IN ('a','b')")
	exec("UPDATE chatter_flags SET withdrawn_at=now()-interval '29 days' WHERE id=1")
	prune := func() {
		t.Helper()
		if err := Prune(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	prune()
	check("SELECT count(*)=0 FROM safety_shares")
	check("SELECT count(*)=2 FROM safety_messages WHERE id IN ('a','b')")
	// The most recent attachment ends first. The older one still retains both messages.
	exec("UPDATE chatter_flags SET expires_at=now()-interval '31 days' WHERE id=2")
	post("host", "host", change{Action: "renew", ID: 2}, 400)
	prune()
	check("SELECT count(*)=2 FROM safety_messages WHERE flag_id=1")
	check("SELECT count(*)=1 FROM chatter_flags")
	// A valid link must not extend evidence retention, even between sweeps.
	last := post("host", "host", change{Action: "messages", Label: "last", Days: 30, Messages: []string{"b"}}, 201)
	read(last, 200)
	exec("UPDATE chatter_flags SET withdrawn_at=now()-interval '31 days'")
	read(last, 404)
	prune()
	check("SELECT count(*)=0 FROM safety_messages WHERE id IN ('a','b')")
	check("SELECT count(*)=0 FROM safety_actions")
	check("SELECT count(*)=0 FROM safety_shares")
	check("SELECT count(*)=0 FROM chatter_flags")
	check("SELECT count(*)=0 FROM chatter_flag_messages")
	for _, deleted := range []string{"bob", "host"} {
		msg := "later"
		if deleted == "host" {
			msg = "c"
		}
		c.Messages = []string{msg}
		post("host", "host", c, 204)
		link.Messages = c.Messages
		token := post("host", "host", link, 201)
		exec("DELETE FROM users WHERE id=$1", ids[deleted])
		read(token, 404)
		check("SELECT count(*)=0 FROM safety_messages WHERE user_id=$1 OR channel_id=$1", ids[deleted])
		for _, table := range []string{"chatter_flags", "chatter_flag_messages", "safety_shares", "safety_share_messages", "safety_share_flags"} {
			check("SELECT count(*)=0 FROM " + table)
		}
	}
}
