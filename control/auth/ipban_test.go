package auth_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/address"
	"github.com/subculture-collective/zaal/control/internal/ipban"
)

func TestTemporaryIPBans(t *testing.T) {
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	token := strings.Repeat("ab", 32)
	t.Setenv("ADDRESS_PROXY_PEER", "127.0.0.1")
	t.Setenv("ADDRESS_PROXY_TOKEN", token)
	t.Setenv("ADDRESS_RECORD", "false")
	t.Setenv("ADDRESS_EXCLUDE_CIDRS", "203.0.113.0/24,2001:db8:1::/48")
	front, err := address.FromEnv()
	check(err)
	t.Setenv("IP_BANS", "")
	if p, err := ipban.FromEnv(front); p != nil || err != nil {
		t.Fatal("expected disabled by default")
	}
	t.Setenv("IP_BANS", "true")
	t.Setenv("IP_BAN_KEY", token)
	if _, err := ipban.FromEnv(front); err == nil {
		t.Fatal("accepted reused key")
	}
	t.Setenv("IP_BAN_KEY", strings.Repeat("cd", 32))
	e := newEnv(t)
	check(ipban.Migrate(ctx, e.db))
	admin, user := e.as(t, "admin707", auth.Admin)
	viewer, _ := e.as(t, "viewer707", auth.Viewer)
	second, _ := e.as(t, "second707", auth.Admin)
	anon := e.client(t)
	const path = "/api/admin/ip-bans"
	const preview = path + "/preview"
	const confirm = path + "/confirm"
	const revoke = path + "/revoke"
	const target = "192.0.2.9"
	const elsewhere = "2001:db8::7"
	const signin = "/api/auth/sign-in"
	if got := admin.get(path); got.body["enabled"] != false {
		t.Fatal("enabled by default")
	}
	// Each front has an independent service instance using the same Postgres.
	serve := func(ip string) string {
		policy, err := ipban.FromEnv(front)
		check(err)
		service, err := auth.New(e.db, auth.Config{PublicURL: "https://localhost", Mailer: e.mail, IPBans: policy, ChatTokenSecret: []byte(strings.Repeat("s", 32))})
		check(err)
		handler := service.Handler()
		proxy := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			for _, name := range []string{"Forwarded", "X-Real-IP", "True-Client-IP", "CF-Connecting-IPv6", "CF-Pseudo-IPv4"} {
				r.Header.Del(name)
			}
			r.Header.Set("X-Zaal-Proxy-Token", token)
			r.Header.Set("CF-Connecting-IP", ip)
			r.Header.Set("X-Forwarded-For", ip)
			handler.ServeHTTP(w, r)
		}))
		t.Cleanup(proxy.Close)
		return proxy.URL
	}
	home, away := serve("::ffff:"+target), serve(elsewhere)
	admin.base, second.base, anon.base, viewer.base = away, away, home, home
	channelMod := e.channelModerator(t)
	channelMod.base = away
	request := func(ip, reason string, minutes int) reply {
		return admin.post(preview, map[string]any{"address": ip, "minutes": minutes, "reason": reason})
	}
	for _, ip := range []string{"192.0.2.8/32", "192.0.2.8-9", "192.0.2.9:80", "203.0.113.5", "2001:db8:1::1", "10.0.0.1", "::1", "127.0.0.1", elsewhere, "2001:db8::8%eth0"} {
		expect(t, "excluded", request(ip, "Repeated spam", 5), 400)
	}
	for _, minutes := range []int{0, 4, 1441} {
		expect(t, "duration", request(target, "Repeated spam", minutes), 400)
	}
	expect(t, "missing reason", request(target, "", 5), 400)
	expect(t, "free text", request(target, target, 5), 400)
	expect(t, "anon", anon.get(path), 401)
	for _, role := range []auth.Role{auth.Viewer, auth.Moderator, auth.Streamer} {
		check(auth.SetRole(ctx, e.db, "viewer707@example.com", role))
		expect(t, "private", viewer.get(path), 403)
		for _, endpoint := range []string{preview, confirm, revoke} {
			expect(t, "denied", viewer.post(endpoint, map[string]any{}), 403)
		}
	}
	makePreview := func(ip string) map[string]any {
		got := request(ip, "Repeated spam", 5)
		expect(t, "preview", got, 200)
		if got.body["scope"] == nil || got.body["warning"] == nil {
			t.Fatal("missing warning or scope")
		}
		return map[string]any{"id": got.body["preview"].(map[string]any)["id"]}
	}
	stale := makePreview(target)
	_, err = e.db.Exec(ctx, "UPDATE ip_bans SET previewed_at=now()-interval '3 minutes' WHERE id=$1", stale["id"])
	check(err)
	expect(t, "expired preview", admin.post(confirm, stale), 409)
	pending := makePreview(target)
	expect(t, "channel moderator preview", channelMod.post(preview, map[string]any{
		"address": target, "reason": "Repeated spam", "minutes": 5,
	}), 403)
	expect(t, "channel moderator confirm", channelMod.post(confirm, pending), 403)
	expect(t, "another admin", second.post(confirm, pending), 409)
	check(auth.SetRole(ctx, e.db, "admin707@example.com", auth.Viewer))
	expect(t, "demoted", admin.post(confirm, pending), 403)
	check(auth.SetRole(ctx, e.db, "admin707@example.com", auth.Admin))
	admin.base = home
	expect(t, "moved to target", admin.post(confirm, pending), 409)
	admin.base = away
	credentials := map[string]string{"email": "viewer707@example.com", "password": password}
	expect(t, "preview has no effect", anon.post(signin, credentials), 200)
	expect(t, "confirm", admin.post(confirm, pending), 201)
	expect(t, "channel moderator list", channelMod.get(path), 403)
	expect(t, "channel moderator revoke", channelMod.post(revoke, pending), 403)
	expect(t, "one use", admin.post(confirm, pending), 409)
	expect(t, "duplicate", admin.post(confirm, makePreview(target)), 409)
	list := admin.get(path)
	data, err := json.Marshal(list.body)
	check(err)
	if list.header.Get("Cache-Control") != "no-store" || len(list.body["bans"].([]any)) != 1 || strings.Contains(string(data), target) || strings.Contains(string(data), "tag") {
		t.Fatal("unexpected active list")
	}
	expect(t, "shared", viewer.do("PUT", "/api/me/name", map[string]string{"name": "new707"}), 403)
	expect(t, "appeal credential", viewer.get("/api/chat/token"), 200)
	expect(t, "spoof", anon.do("POST", signin, credentials, "Forwarded", "for=other", "X-Forwarded-For", elsewhere, "CF-Connecting-IP", elsewhere, "X-Real-IP", elsewhere), 403)
	for _, endpoint := range []string{"sign-in", "sign-up", "verify-email", "password-reset/confirm", "sign-in/two-factor", "passkey/begin", "passkey/finish"} {
		expect(t, endpoint, anon.post("/api/auth/"+endpoint, credentials), 403)
	}
	expect(t, "help", anon.post("/api/auth/password-reset", map[string]string{"email": "nobody@example.com"}), 202)
	anon.base = serve(target)
	expect(t, "restart", anon.post(signin, credentials), 403)
	anon.base = serve("")
	expect(t, "no fallback", anon.post(signin, credentials), 503)
	anon.base = away
	expect(t, "different network", anon.post(signin, credentials), 200)
	expect(t, "lift", second.post(revoke, pending), 204)
	anon.base = home
	expect(t, "immediate lift", anon.post(signin, credentials), 200)
	var audited bool
	check(e.db.QueryRow(ctx, `SELECT tag IS NULL AND actor=$2 AND created_at IS NOT NULL AND revoked_at IS NOT NULL AND revoked_by=$3 AND reason='Repeated spam' FROM ip_bans WHERE id=$1`, pending["id"], user["id"], second.get("/api/me").body["id"]).Scan(&audited))
	if !audited {
		t.Fatal("missing revoke audit")
	}
	admin.base = home
	v6 := makePreview(elsewhere)
	expect(t, "IPv6", admin.post(confirm, v6), 201)
	anon.base = away
	expect(t, "blocked v6", anon.post(signin, credentials), 403)
	check(ipban.Revoke(ctx, e.db, v6["id"].(string), "operator"))
	expect(t, "lockout recovery", anon.post(signin, credentials), 200)
	expired := makePreview(elsewhere)
	expect(t, "again", admin.post(confirm, expired), 201)
	_, err = e.db.Exec(ctx, "UPDATE ip_bans SET expires_at=now() WHERE id=$1", expired["id"])
	check(err)
	expect(t, "immediate expiry", anon.post(signin, credentials), 200)
	check(ipban.Prune(ctx, e.db))
	check(e.db.QueryRow(ctx, "SELECT expired_at=expires_at AND tag IS NULL AND revoked_at IS NULL FROM ip_bans WHERE id=$1", expired["id"]).Scan(&audited))
	if !audited {
		t.Fatal("missing expiry audit")
	}
	_, err = e.db.Exec(ctx, "UPDATE ip_bans SET expired_at=now()-interval '31 days' WHERE id=$1", expired["id"])
	check(err)
	check(ipban.Prune(ctx, e.db))
	var cleaned bool
	check(e.db.QueryRow(ctx, "SELECT NOT EXISTS (SELECT FROM ip_bans WHERE id IN ($1,$2))", expired["id"], stale["id"]).Scan(&cleaned))
	if !cleaned {
		t.Fatal("expired records retained")
	}
}
