package chat_test

import (
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/internal/address"
	"github.com/subculture-collective/zaal/control/internal/ipban"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

func TestSocketBan(t *testing.T) {
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	check(err)
	port := uint32(l.Addr().(*net.TCPAddr).Port)
	check(l.Close())
	pg, err := pgtest.Start(port, "")
	check(err)
	t.Cleanup(func() { _ = pg.Stop() })
	db, err := pgxpool.New(ctx, pg.URL)
	check(err)
	t.Cleanup(db.Close)
	check(ipban.Migrate(ctx, db))

	const actor = "65f638cc-053f-4ea0-b097-409a9df76e22"
	token := strings.Repeat("ab", 32)
	t.Setenv("ADDRESS_PROXY_PEER", "127.0.0.1")
	t.Setenv("ADDRESS_PROXY_TOKEN", token)
	t.Setenv("ADDRESS_RECORD", "false")
	t.Setenv("ADDRESS_EXCLUDE_CIDRS", "203.0.113.0/24,2001:db8:1::/48")
	t.Setenv("IP_BANS", "true")
	t.Setenv("IP_BAN_KEY", strings.Repeat("cd", 32))
	front, err := address.FromEnv()
	check(err)
	policy, err := ipban.FromEnv(front)
	check(err)
	internal := http.NewServeMux()
	policy.SendCheck(internal, db)
	control := httptest.NewServer(internal)
	t.Cleanup(control.Close)
	cfg := unlimited
	cfg.CheckSend = ipban.CheckSend(control.URL)
	t.Setenv("CENTRIFUGO_RPC_PROXY_HTTP_HEADERS", "X-Zaal-Socket-Proof")
	stack := startStack(ctx, t, cfg)
	stamp := func(r *http.Request, ip string) {
		r.Header.Set("CF-Connecting-IP", ip)
		r.Header.Set("X-Forwarded-For", ip)
		r.Header.Set("X-Zaal-Proxy-Token", token)
	}
	socket := func(index int, ip string) string {
		u, err := url.Parse(stack.gateways[index])
		check(err)
		gateway, err := policy.Gateway(u.Host)
		check(err)
		proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			stamp(r, ip)
			r.Header.Set("X-Zaal-Socket-Proof", strings.Repeat("f", 128))
			gateway.ServeHTTP(w, r)
		}))
		t.Cleanup(proxy.Close)
		return "ws" + strings.TrimPrefix(proxy.URL, "http") + "/connection/websocket"
	}
	const room = "chat:alice.hang"
	const target = "192.0.2.5"
	shared := socket(0, "::ffff:"+target)
	other := socket(1, "2001:db8::5")
	alice := join(ctx, t, shared, viewer("alice"), room)
	bob := join(ctx, t, socket(1, target), viewer("bob"), room)
	mod := join(ctx, t, other, moderator("mod"), room)
	alice.send(ctx, t, "before")
	admin := httptest.NewRequest("POST", "/", nil)
	admin.RemoteAddr = "127.0.0.1:8888"
	stamp(admin, "192.0.2.7")
	create := func() string {
		b, err := policy.Preview(admin, db, actor, target, "Repeated spam", 5)
		check(err)
		_, err = policy.Confirm(admin, db, actor, b.ID)
		check(err)
		return b.ID
	}
	id := create()
	send := map[string]any{"text": "blocked", "ip": "2001:db8::5"}
	blocked := func(m *member) { t.Helper(); m.refused(ctx, t, "chat:send", send, 403, "temporarily restricted") }
	blocked(alice)
	blocked(bob)
	alice.history(ctx, t)
	blocked(join(ctx, t, shared, viewer("alice"), room))
	join(ctx, t, other, viewer("alice"), room).send(ctx, t, "same account away")
	join(ctx, t, stack.gateways[1], viewer("alice"), room).refused(ctx, t, "chat:send", send, 503, "unavailable")
	mod.rpc(ctx, t, "chat:ban", map[string]any{"user_id": bob.id}, nil)
	bob.rpc(ctx, t, "chat:appeal", map[string]any{"action": "submit", "text": "please review"}, nil)
	stack.restart()
	blocked(alice)
	check(ipban.Revoke(ctx, db, id, actor))
	alice.send(ctx, t, "lifted")
	bob.refused(ctx, t, "chat:send", send, 425, "banned")
	id = create()
	blocked(alice)
	_, err = db.Exec(ctx, "UPDATE ip_bans SET expires_at=now() WHERE id=$1", id)
	check(err)
	alice.send(ctx, t, "expired")
}
