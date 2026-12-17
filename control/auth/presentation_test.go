package auth_test

import (
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
)

func TestPresentation(t *testing.T) {
	e := newEnv(t, func(cfg *auth.Config) { cfg.ChatTokenSecret = []byte("a chat secret of at least 32 bytes") })
	a, _ := e.as(t, "alice", auth.Streamer)
	b, _ := e.as(t, "bob", auth.Admin)
	v, _ := e.as(t, "viewer", auth.Viewer)
	const path = "/api/channel/presentation"
	state := map[string]string{"screen": "brb", "title": "Break", "until": "2030-05-01T10:00:00Z", "link": "https://example.com", "next": "Final"}
	expect(t, "viewer", v.do("PUT", path, state), 403)
	expect(t, "enable", a.do("PUT", path, state), 200)
	if b.get(path).body["screen"] != nil {
		t.Fatal("cross-channel read")
	}
	expect(t, "anonymous", e.client(t).get(path+"/source"), 401)
	code := a.post("/api/channel/events/pair", nil).body["code"].(string)
	grant := e.client(t).do("POST", "/api/channel/events/source", nil, "Authorization", "Bearer "+code)
	read := func() reply {
		return e.client(t).do("GET", path+"/source", nil, "Authorization", "Bearer "+grant.body["credential"].(string))
	}
	got := read()
	expect(t, "paired", got, 200)
	for k, value := range state {
		if got.body[k] != value {
			t.Errorf("wrong %s", k)
		}
	}
	state["link"] = "javascript:alert(1)"
	expect(t, "unsafe link", a.do("PUT", path, state), 400)
	expect(t, "clear", a.do("PUT", path, map[string]string{}), 200)
	if len(read().body) != 0 {
		t.Fatal("source still active")
	}
}
