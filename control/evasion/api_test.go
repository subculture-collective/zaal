package evasion

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/address"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

var fixture = pgtest.NewTemplate(auth.Migrate, address.Migrate, Migrate, Migrate)

func TestMain(m *testing.M) { fixture.Run(m) }

func broker(t *testing.T) jetstream.JetStream {
	t.Helper()
	bin := os.Getenv("NATS_SERVER_BIN")
	if bin == "" {
		bin = "../../.tools/bin/nats-server"
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "-a", "127.0.0.1", "-p", strings.TrimPrefix(addr, "127.0.0.1:"), "-js", "-sd", t.TempDir())
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	deadline := time.Now().Add(5 * time.Second)
	for {
		nc, err := nats.Connect("nats://" + addr)
		if err == nil {
			t.Cleanup(nc.Close)
			service, err := chat.New(t.Context(), nc, chat.Config{})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(service.Close)
			js, err := jetstream.New(nc)
			if err != nil {
				t.Fatal(err)
			}
			return js
		}
		if time.Now().After(deadline) {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestReview(t *testing.T) {
	ctx := t.Context()
	db := fixture.Pool(t)
	js := broker(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	run := func(sql string, args ...any) {
		t.Helper()
		_, err := db.Exec(ctx, sql, args...)
		check(err)
	}
	sessions := map[string]*http.Cookie{}
	create := func(name, role string) string {
		var id string
		check(db.QueryRow(ctx, "INSERT INTO users(name,role,email,password_hash) VALUES($1,$2,$1||'@example.org','x') RETURNING id", name, role).Scan(&id))
		sum := sha256.Sum256([]byte(id))
		run("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval '1 hour')", sum[:], id)
		sessions[id] = &http.Cookie{Name: auth.CookieName, Value: id}
		sessions[role] = sessions[id]
		return id
	}
	admin := create("admin", "admin")
	channelMod := create("RoomMod", "viewer")
	original := create("MountainFox", "viewer")
	third := create("OtherUser", "viewer")
	create("moderator", "moderator")
	owner := create("room", "streamer")
	run("INSERT INTO channel_moderators VALUES ($1,$2)", owner, channelMod)
	if ok, err := auth.CanModerate(ctx, db, channelMod, owner); err != nil || !ok {
		t.Fatalf("expected active channel grant, got %v, %v", ok, err)
	}
	sessions["channel moderator"] = sessions[channelMod]
	proof := strings.Repeat("ab", 32)
	t.Setenv("ADDRESS_PROXY_PEER", "127.0.0.1")
	t.Setenv("ADDRESS_PROXY_TOKEN", proof)
	t.Setenv("ADDRESS_EXCLUDE_CIDRS", "203.0.113.0/24,2001:db8:1::/48")
	t.Setenv("ADDRESS_MATCH_KEY", strings.Repeat("cd", 32))
	t.Setenv("ADDRESS_RECORD", "true")
	verifier, err := address.FromEnv()
	check(err)
	service, err := auth.New(db, auth.Config{PublicURL: "https://example.org", Mailer: &auth.DirMailer{Dir: t.TempDir()}, ChatTokenSecret: []byte(strings.Repeat("s", 32)), Addresses: verifier})
	check(err)
	user := service.SessionUser
	mux := http.NewServeMux()
	const path = "/api/admin/evasion"
	request := func(role, body string, want int) []review {
		t.Helper()
		method := "GET"
		if body != "" {
			method = "POST"
		}
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		if role != "" {
			r.AddCookie(sessions[role])
		}
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want || want != 404 && w.Header().Get("Cache-Control") != "no-store" {
			t.Fatalf("%s %s got %d want %d", role, method, w.Code, want)
		}
		if (want == 401 || want == 403) && w.Body.Len() != 0 {
			t.Fatalf("%s %s returned a body on denied access", role, method)
		}
		var items []review
		if want == 200 {
			check(json.Unmarshal(w.Body.Bytes(), &items))
			var raw []map[string]any
			check(json.Unmarshal(w.Body.Bytes(), &raw))
			for _, item := range raw {
				if len(item) != 8 {
					t.Fatal("unexpected fields in queue")
				}
			}
		}
		return items
	}
	Routes(mux, db, js, user, false)
	request("admin", "", 404)
	Routes(mux, db, js, user, true)
	list := func(want int) []review {
		t.Helper()
		items := request("admin", "", 200)
		if len(items) != want {
			t.Fatalf("got %d cases, want %d", len(items), want)
		}
		return items
	}
	// Issue real chat tokens through a synthetic front. Missing headers
	// leave the previous observation in place.
	handler := service.Handler()
	observe := func(id, ip string) {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/chat/token", nil)
		r.AddCookie(sessions[id])
		r.RemoteAddr = "127.0.0.1:1234"
		if ip != "" {
			r.Header.Set("X-Zaal-Proxy-Token", proof)
			r.Header.Set("CF-Connecting-IP", ip)
			r.Header.Set("X-Forwarded-For", ip)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("chat token status %d", w.Code)
		}
	}
	const shared = "192.0.2.8"
	observe(original, shared)
	state, err := js.KeyValue(ctx, "CHAT_MODERATION")
	check(err)
	ban := "ban." + original + ".room.hang"
	rev, err := state.Put(ctx, ban, nil)
	check(err)
	candidate := create("mountainfox2", "viewer")
	observe(candidate, shared)
	list(0) // Issuance alone.
	post := func(room string) uint64 {
		var name string
		check(db.QueryRow(ctx, "SELECT name FROM users WHERE id=$1", candidate).Scan(&name))
		data, err := json.Marshal(chat.Message{UserID: candidate, User: name, Text: "private fixture",
			Channel: "chat:" + room + ".hang", ReceivedAtMS: time.Now().UnixMilli()})
		check(err)
		ack, err := js.Publish(ctx, "chatuser."+candidate, data)
		check(err)
		return ack.Sequence
	}
	time.Sleep(3 * time.Millisecond) // Chat timestamps have millisecond precision.
	post("unrelated")
	post("other")
	time.Sleep(3 * time.Millisecond)
	observe(candidate, shared)
	list(0)
	first := post("room")
	observe(candidate, "")
	list(0) // The old observation cannot substantiate a later post.
	time.Sleep(3 * time.Millisecond)
	observe(candidate, shared)
	item := list(1)[0]
	if item.Original != "MountainFox" || item.Candidate != "mountainfox2" || item.Channel != "chat:room.hang" ||
		!item.Banned.Before(item.Created) || !item.Created.Before(item.Posted) || !item.Posted.Before(item.Expires) {
		t.Fatal("wrong review details")
	}
	decide := func(id, decision string) string { return fmt.Sprintf(`{"id":%q,"decision":%q}`, id, decision) }
	for role, code := range map[string]int{"": 401, "viewer": 403, "moderator": 403, "streamer": 403, "channel moderator": 403} {
		request(role, "", code)
		request(role, decide(item.ID, "confirm"), code)
		request(role, decide(item.ID, "dismiss"), code)
	}
	list(1) // Denied decisions must leave the case open for the site admin.
	request("admin", decide(item.ID, "ban"), 400)
	run("UPDATE users SET role='moderator' WHERE id=$1", admin)
	request("admin", "", 403)
	request("admin", decide(item.ID, "confirm"), 403)
	run("UPDATE users SET role='admin' WHERE id=$1", admin)
	old := mux
	mux = http.NewServeMux()
	Routes(mux, db, js, user, true)
	list(0) // Rotation/restart with two retained, equal tags.
	mux = old
	run("UPDATE users SET name='Housemate' WHERE id=$1", candidate)
	post("room")
	time.Sleep(3 * time.Millisecond)
	observe(candidate, shared)
	list(0)
	run("UPDATE users SET name='MountainFox9' WHERE id=$1", candidate)
	list(0) // A rename cannot turn an unrelated post into a matching one.
	run("UPDATE users SET name='mountainfox2' WHERE id=$1", candidate)
	observe(third, shared)
	list(0) // School or VPN, including an older third observation.
	run("UPDATE address_observations SET observed_at=now()-interval '3 hours' WHERE user_id=$1", third)
	list(0)
	observe(third, "192.0.2.9")
	observe(candidate, "192.0.2.10")
	list(0) // Network change.
	request("admin", decide(item.ID, "confirm"), 409)
	observe(candidate, shared)
	stream, err := js.Stream(ctx, "CHAT_USERS")
	check(err)
	check(stream.DeleteMsg(ctx, first))
	list(0)
	post("room")
	post("room")
	time.Sleep(3 * time.Millisecond)
	observe(candidate, shared)
	item = list(1)[0]
	request("admin", decide(item.ID, "dismiss"), 204)
	request("admin", decide(item.ID, "confirm"), 409)
	post("room")
	time.Sleep(3 * time.Millisecond)
	observe(candidate, shared)
	list(0)
	var audited bool
	check(db.QueryRow(ctx, `SELECT EXISTS(SELECT FROM evasion_decisions WHERE reviewer_id=$1 AND banned_id=$2 AND candidate_id=$3 AND ban_revision=$4 AND decision='dismiss')`, admin, original, candidate, rev).Scan(&audited))
	if !audited {
		t.Fatal("missing decision")
	}
	run("DELETE FROM users WHERE id=$1", candidate)
	var n int
	count := func(want int) {
		t.Helper()
		check(db.QueryRow(ctx, "SELECT count(*) FROM evasion_decisions").Scan(&n))
		if n != want {
			t.Fatalf("audit rows %d want %d", n, want)
		}
	}
	count(0)
	candidate = create("MountainFox3", "viewer")
	time.Sleep(3 * time.Millisecond)
	post("room")
	time.Sleep(3 * time.Millisecond)
	observe(candidate, shared)
	item = list(1)[0]
	check(state.Delete(ctx, ban))
	list(0)
	request("admin", decide(item.ID, "confirm"), 409)
	_, err = state.Put(ctx, ban, nil)
	check(err)
	list(0) // Replacement ban cannot inherit activity or an earlier signup.
	run("DELETE FROM users WHERE id=$1", candidate)
	candidate = create("MountainFox4", "viewer")
	time.Sleep(3 * time.Millisecond)
	post("room")
	time.Sleep(3 * time.Millisecond)
	observe(candidate, shared)
	item = list(1)[0]
	request("admin", decide(item.ID, "confirm"), 204)
	list(0)
	count(1)
	_, err = state.Get(ctx, ban)
	check(err)
	if _, err = state.Get(ctx, "ban."+candidate+".room.hang"); err != jetstream.ErrKeyNotFound {
		t.Fatal("confirmation affected candidate")
	}
	run("DELETE FROM users WHERE id=$1", admin)
	count(1)
	run("UPDATE evasion_decisions SET decided_at=now()-interval '25 hours'")
	check(Prune(ctx, db))
	count(0)
	run("UPDATE address_observations SET observed_at=now()-interval '31 minutes' WHERE user_id=$1", original)
	// Even without a restart, a recycled address cannot revive expired evidence.
	q := queue{db: db, js: js, since: time.Now().Add(-time.Hour)}
	items, err := q.open(ctx)
	check(err)
	if len(items) != 0 {
		t.Fatal("expired observation matched")
	}
	run("UPDATE address_observations SET observed_at=now()-interval '25 minutes' WHERE user_id=$1", original)
	items, err = q.open(ctx)
	check(err)
	if len(items) != 1 {
		t.Fatal("expected an unexpired case")
	}
	run("DELETE FROM users WHERE id=$1", original)
	items, err = q.open(ctx)
	check(err)
	if len(items) != 0 {
		t.Fatal("deleted original matched")
	}
}
