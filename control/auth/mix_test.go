package auth_test

import (
	"net/http/httptest"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/channel"
)

func TestMixLayers(t *testing.T) {
	e := newEnv(t, func(cfg *auth.Config) { cfg.ChatTokenSecret = []byte("a chat secret of at least 32 bytes") })
	if err := channel.Migrate(t.Context(), e.db); err != nil {
		t.Fatal(err)
	}
	a, user := e.as(t, "Alice", auth.Streamer)
	b, _ := e.as(t, "bob", auth.Streamer)
	v, _ := e.as(t, "viewer", auth.Viewer)
	server := httptest.NewServer(e.service.InternalHandler())
	t.Cleanup(server.Close)
	internal := &client{t: t, http: server.Client(), base: server.URL}
	const path = "/api/channel/mix"
	const read = "/internal/stage/mix?grant=1&room="
	all := map[string]bool{"scenes": true, "names": true, "alerts": true, "ticker": true}
	expect(t, "private", a.get(read+"alice"), 404)
	expect(t, "viewer", v.do("PUT", path, all), 403)
	expect(t, "scene", a.do("PUT", "/api/channel/presentation", map[string]string{"screen": "brb"}), 200)
	expect(t, "enable", a.do("PUT", path, all), 200)
	got := internal.get(read + "alice")
	expect(t, "enabled", got, 200)
	if got.body["channel"] != "events:"+user["id"].(string) || got.body["token"] == nil || got.body["names"] != true || got.body["scene"].(map[string]any)["screen"] != "brb" || got.body["items"] == nil {
		t.Fatal("missing channel layers")
	}
	for key := range all {
		if b.get(path).body[key] != false {
			t.Errorf("%s enabled by default", key)
		}
	}
	expect(t, "disable", a.do("PUT", path, map[string]bool{}), 200)
	for _, room := range []string{"bob", "alice"} {
		off := internal.get(read + room)
		expect(t, "off", off, 200)
		if off.body["names"] != false || off.body["token"] == nil || len(off.body) != 4 {
			t.Errorf("unexpected layers for %s", room)
		}
	}
}
