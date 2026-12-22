package chat_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
)

// TestVerifiedEmailRule covers each choice of who must have confirmed their email address
// before chatting, and who is never asked.
func TestVerifiedEmailRule(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	type profile struct {
		verified, moderator, vip, down bool
		age                            time.Duration
	}
	accounts := map[string]profile{
		"user-alice":  {age: 400 * 24 * time.Hour},                  // the owner, unconfirmed
		"user-mod":    {age: time.Hour, moderator: true},            // a channel moderator, unconfirmed
		"user-vip":    {age: time.Hour, vip: true},                  // a channel VIP, unconfirmed
		"user-old":    {age: 30 * 24 * time.Hour},                   // unconfirmed, a month old
		"user-fresh":  {age: time.Hour},                             // unconfirmed, an hour old
		"user-sure":   {age: time.Hour, verified: true},             // confirmed, an hour old
		"user-talker": {age: time.Hour},                             // unconfirmed, chatted before the rule
		"user-flaky":  {age: time.Hour, verified: true, down: true}, // controld fails for them
	}
	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Channel, Actor string }
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			return
		}
		a := accounts[req.Actor]
		if a.down {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte("{}"))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"allowed":   a.moderator || req.Actor == "user-"+req.Channel,
			"verified":  a.verified,
			"vip":       a.vip,
			"createdMS": time.Now().Add(-a.age).UnixMilli(),
			"arrivals":  1,
		})
	}))
	defer control.Close()
	cfg := unlimited
	cfg.Control = chat.NewFollowClient(control.URL)
	s := startStack(ctx, t, cfg)

	const room = "chat:alice.hang"
	enter := func(name, role string) *member { return join(ctx, t, s.gateways[0], account{name, role}, room) }
	owner, mod, vip := enter("alice", "streamer"), enter("mod", "viewer"), enter("vip", "viewer")
	old, fresh, sure, talker, flaky := enter("old", "viewer"), enter("fresh", "viewer"), enter("sure", "viewer"), enter("talker", "viewer"), enter("flaky", "viewer")
	talker.send(ctx, t, "before the rule")
	set := func(who string, days int) {
		t.Helper()
		owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": map[string]any{"verified": map[string]any{"who": who, "days": days}}}, nil)
	}
	for _, bad := range []map[string]any{{"who": "everyone"}, {"who": "new", "days": 0}, {"who": "new", "days": 91}, {"who": "all", "days": 3}} {
		owner.refused(ctx, t, "chat:screening", map[string]any{"rules": map[string]any{"verified": bad}}, 400, "confirm their email")
	}
	mod.refused(ctx, t, "chat:screening", map[string]any{"rules": map[string]any{}}, 403, "owner")

	set("all", 0)
	for _, m := range []*member{old, fresh, talker} {
		m.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 432, "this channel asks chatters to confirm their email address first")
	}
	flaky.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 429, "could not check your email address")
	for _, m := range []*member{owner, mod, vip, sure} {
		m.send(ctx, t, "all: "+m.name)
	}

	set("new", 7)
	fresh.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 432, "this channel asks accounts under 7 days old to confirm their email address first")
	for _, m := range []*member{old, sure, mod} {
		m.send(ctx, t, "new: "+m.name)
	}

	set("first", 0)
	fresh.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 432, "this channel asks new chatters to confirm their email address before their first message")
	// talker and old chatted here before; sure has confirmed.
	for _, m := range []*member{talker, old, sure} {
		m.send(ctx, t, "first: "+m.name)
	}

	set("", 0)
	fresh.send(ctx, t, "rule off")
	var rules struct {
		Verified struct {
			Who string `json:"who"`
		} `json:"verified"`
	}
	owner.rpc(ctx, t, "chat:screening", nil, &rules)
	if rules.Verified.Who != "" {
		t.Fatalf("rule after turning it off = %+v", rules)
	}
}
