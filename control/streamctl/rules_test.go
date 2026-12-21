package streamctl

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/points"
)

func broker(t *testing.T) *nats.Conn {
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
	l.Close()
	cmd := exec.Command(bin, "-a", "127.0.0.1", "-p", strings.TrimPrefix(addr, "127.0.0.1:"))
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cmd.Process.Kill(); _ = cmd.Wait() })
	deadline := time.Now().Add(5 * time.Second)
	for {
		nc, err := nats.Connect("nats://" + addr)
		if err == nil {
			t.Cleanup(nc.Close)
			return nc
		}
		if time.Now().After(deadline) {
			t.Fatal(err)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestRules(t *testing.T) {
	ctx := t.Context()
	db := commandDB.Pool(t)
	owner := &auth.User{Name: "Alice", Role: auth.Streamer}
	if err := db.QueryRow(ctx, "INSERT INTO users(email,name,password_hash,role) VALUES('a@example.com','Alice','x','streamer') RETURNING id").Scan(&owner.ID); err != nil {
		t.Fatal(err)
	}
	actor := owner
	nc := broker(t)
	publish := points.TrackStreams(db, events.New(nc))
	changes := make(chan string, 20)
	h := Handler{DB: db, User: func(*http.Request) (*auth.User, error) { return actor, nil }, Publish: func(id, kind, value string) { changes <- value; publish(id, kind, value) }}
	if err := h.Subscribe(ctx, nc); err != nil {
		t.Fatal(err)
	}
	if err := nc.Flush(); err != nil {
		t.Fatal(err)
	}
	mux := http.NewServeMux()
	h.Routes(mux)
	call := func(method, suffix, body string, status int) string {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/channels/alice/mix-rules"+suffix, strings.NewReader(body)))
		if w.Code != status {
			t.Fatalf("%s: %d %s", body, w.Code, w.Body)
		}
		return w.Body.String()
	}
	actor = nil
	call("GET", "", "", 401)
	actor = &auth.User{Name: "Helper", Role: auth.Moderator}
	if err := db.QueryRow(ctx, "INSERT INTO users(email,name,password_hash,role) VALUES('m@example.com','Helper','x','moderator') RETURNING id").Scan(&actor.ID); err != nil {
		t.Fatal(err)
	}
	call("GET", "", "", 403)
	call("POST", "", `{"trigger":"follow","action":"remove"}`, 403)
	actor = owner
	call("POST", "", `{"trigger":"chat.minute","action":"remove"}`, 400)
	call("POST", "", `{"trigger":"follow","action":"play","value":"https://example.org"}`, 400)
	for _, kind := range []string{"follow", "raid.in", "live", "goal.reached", "deck.now_playing", "chat.minute"} {
		level := 0
		if kind == "raid.in" {
			level = 10
		}
		if kind == "chat.minute" {
			level = 2
		}
		call("POST", "", fmt.Sprintf(`{"trigger":%q,"threshold":%d,"action":"show","value":"names"}`, kind, level), 201)
	}
	var list []rule
	if err := json.Unmarshal([]byte(call("GET", "", "", 200)), &list); err != nil || len(list) != 6 || !list[0].Enabled {
		t.Fatalf("%+v %v", list, err)
	}
	wait := func() {
		t.Helper()
		select {
		case got := <-changes:
			if got != "show" {
				t.Fatal(got)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("no mix change in two seconds")
		}
	}
	follow := fmt.Sprintf("/%d", list[0].ID)
	call("PUT", follow, `{"enabled":false}`, 204)
	if err := h.fire(ctx, owner.ID, "", "follow", "disabled", 0); err != nil {
		t.Fatal(err)
	}
	call("PUT", follow, `{"enabled":true}`, 204)
	// A streamer's test alert does not run their rules.
	publish.Test(owner.ID, "follow", "Test viewer")
	publish.Test(owner.ID, "raid.in", `{"viewers":100}`)
	select {
	case got := <-changes:
		t.Fatalf("a test event changed the mix: %s", got)
	case <-time.After(300 * time.Millisecond):
	}
	for _, kind := range []string{"follow", "live", "goal.reached", "deck.now_playing"} {
		publish(owner.ID, kind, "alice.hang")
		wait()
	}
	publish(owner.ID, "live", "alice.hang")
	publish(owner.ID, "raid.in", `{"viewers":9}`)
	publish(owner.ID, "raid.in", `{"viewers":10}`)
	wait()
	for _, id := range []string{"a", "a", "b", "c"} {
		msg := chat.Message{Channel: "chat:alice.hang", UserID: owner.ID, ID: id}
		data, _ := json.Marshal(msg)
		if err := nc.Publish("chatreplay.alice.hang."+id, data); err != nil {
			t.Fatal(err)
		}
	}
	wait()
	// Race deliveries of the same trigger instance.
	var wg sync.WaitGroup
	for range 4 {
		wg.Go(func() {
			if err := h.fire(ctx, owner.ID, "", "follow", "repeat", 0); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	wait()
	var firings, commands int
	var shown bool
	if err := db.QueryRow(ctx, `SELECT (SELECT count(*) FROM streamctl_rule_firings),
 (SELECT count(*) FROM streamctl_commands), (mix_layers->>'names')::boolean FROM users WHERE id=$1`, owner.ID).Scan(&firings, &commands, &shown); err != nil || firings != 7 || commands != 7 || !shown || len(changes) != 0 {
		t.Fatalf("%d firings, %d commands, shown %t, %v", firings, commands, shown, err)
	}
}
