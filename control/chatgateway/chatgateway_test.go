package chatgateway

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/golang-jwt/jwt/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

var testDB = pgtest.NewTemplate(auth.Migrate)

func TestMain(m *testing.M) { testDB.Run(m) }

func weight(n int) *int { return &n }

func TestChoose(t *testing.T) {
	db := testDB.Pool(t)
	users := map[string]*auth.User{}
	for name, role := range map[string]auth.Role{
		"alice": auth.Streamer, "bob": auth.Streamer, "mod": auth.Moderator, "boss": auth.Admin,
		"helper": auth.Viewer, "viewer": auth.Viewer,
	} {
		u := &auth.User{Name: name, Role: role}
		if err := db.QueryRow(t.Context(), `INSERT INTO users (email, name, role, password_hash) VALUES ($1, $2, $3, '') RETURNING id`,
			name+"@example.com", name, role).Scan(&u.ID); err != nil {
			t.Fatal(err)
		}
		users[name] = u
	}
	if _, err := db.Exec(t.Context(), `INSERT INTO channel_moderators (channel_id, user_id) VALUES ($1, $2)`,
		users["alice"].ID, users["helper"].ID); err != nil {
		t.Fatal(err)
	}
	pub, key, _ := ed25519.GenerateKey(nil)
	h := New(Config{Gateways: []Gateway{
		{ID: "a", URL: "wss://a.example/connection/websocket"},
		{ID: "b", URL: "wss://b.example/connection/websocket"},
	}}, key, db, func(r *http.Request) (*auth.User, error) { return users[r.Header.Get("X-Test-User")], nil })
	mux := http.NewServeMux()
	h.Routes(mux)
	ask := func(user, query string) Reply {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/chat/gateways?"+query, nil)
		r.Header.Set("X-Test-User", user)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		var reply Reply
		if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil || w.Code != 200 || reply.Gateways == nil {
			t.Fatalf("%s: %d %s", user, w.Code, w.Body)
		}
		return reply
	}

	for _, tc := range []struct {
		user, channel string
		remote, token bool
	}{
		{"", "chat:alice.hang", true, false},
		{"viewer", "chat:alice.hang", true, true},
		{"bob", "chat:alice.hang", true, true}, // a streamer in somebody else's chat
		{"helper", "chat:bob.hang", true, true},
		// Whoever has powers in the channel stays at home.
		{"alice", "chat:alice.hang", false, false},
		{"alice", "chat:Alice.hang", false, false},
		{"helper", "chat:alice.hang", false, false},
		{"mod", "chat:alice.hang", false, false},
		{"boss", "chat:test.hang", false, false},
	} {
		got := ask(tc.user, "channel="+tc.channel)
		if (len(got.Gateways) == 2) != tc.remote || (got.Token != "") != tc.token {
			t.Errorf("%q in %s got %+v", tc.user, tc.channel, got)
		}
		if !tc.token {
			continue
		}
		var claims struct {
			jwt.RegisteredClaims
			Meta struct{ Proof string }
		}
		if _, err := jwt.ParseWithClaims(got.Token, &claims, func(*jwt.Token) (any, error) { return pub, nil }); err != nil {
			t.Fatal(err)
		}
		proof, err := chattoken.CheckProof(pub, claims.Meta.Proof)
		want := chattoken.Proof{UserID: users[tc.user].ID, Name: tc.user, Role: string(users[tc.user].Role), Channel: tc.channel}
		if err != nil || proof != want || claims.Subject != want.UserID {
			t.Errorf("%s: proof %+v, %v; want %+v", tc.user, proof, err, want)
		}
	}
	for _, g := range h.gateways {
		g.set(false)
	}
	if got := ask("viewer", "channel=chat:alice.hang"); len(got.Gateways) != 0 || got.Token != "" {
		t.Errorf("with every gateway down: %+v", got)
	}
}

func TestOrder(t *testing.T) {
	h := New(Config{Gateways: []Gateway{
		{ID: "big", URL: "big", Weight: weight(3)}, {ID: "small", URL: "small"}, {ID: "spare", URL: "spare", Weight: weight(0)},
	}}, nil, nil, nil)
	first := map[string]int{}
	for range 4000 {
		got := h.order()
		if len(got) != 3 || got[2] != "spare" {
			t.Fatalf("order %v", got)
		}
		first[got[0]]++
	}
	if n := first["big"]; n < 2850 || n > 3150 {
		t.Errorf("the gateway with 3 of 4 shares came first %d times in 4000", n)
	}
	// Only the spare is left.
	h.gateways[0].set(false)
	h.gateways[1].set(false)
	if got := h.order(); len(got) != 1 || got[0] != "spare" {
		t.Errorf("order %v, want the spare", got)
	}
}

func TestCheck(t *testing.T) {
	status := http.StatusBadRequest
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(status) }))
	defer server.Close()
	h := New(Config{}, nil, nil, nil)
	address := "ws" + strings.TrimPrefix(server.URL, "http") + "/connection/websocket"
	if err := h.check(context.Background(), address); err != nil {
		t.Errorf("a gateway that answers: %v", err)
	}
	status = http.StatusBadGateway
	if err := h.check(context.Background(), address); err == nil {
		t.Error("status 502 passed")
	}
	server.Close()
	if err := h.check(context.Background(), address); err == nil {
		t.Error("a stopped gateway passed")
	}

	g := &gateway{Gateway: Gateway{ID: "checked"}}
	g.set(true)
	down, up := errors.New("refused"), error(nil)
	for i, step := range []struct {
		err  error
		want bool
	}{{down, false}, {up, false}, {up, false}, {up, true}, {down, true}, {up, true}, {down, true}, {down, false}} {
		if g.observe(step.err); g.up.Load() != step.want {
			t.Fatalf("after check %d: up = %v", i+1, g.up.Load())
		}
	}
}

func TestLoad(t *testing.T) {
	path := filepath.Join(t.TempDir(), "gateways.json")
	for text, want := range map[string]string{
		`{"gateways":[{"id":"chat-1","url":"wss://chat.example/connection/websocket","weight":0}]}`: "",
		`{"gateways":[{"id":"local","url":"ws://127.0.0.1:1/connection/websocket"}]}`:               "",
		`{"gateways":[]}`: "",
		`{"gateways":[{"id":"a","url":"ws://chat.example/"}]}`:                                             "wss",
		`{"gateways":[{"id":"a","url":"wss://u:p@chat.example/"}]}`:                                        "wss",
		`{"gateways":[{"id":"A","url":"wss://chat.example/"}]}`:                                            "id",
		`{"gateways":[{"id":"a","url":"wss://chat.example/"},{"id":"a","url":"wss://other.example/"}]}`:    "once",
		`{"gateways":[{"id":"a","url":"wss://chat.example/","weight":-1}]}`:                                "weight",
		`{"gateways":[{"id":"a","url":"wss://chat.example/","health_url":"https://chat.example/health"}]}`: "unknown field",
	} {
		if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := Load(path); (err == nil) != (want == "") || err != nil && !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v, want %q", text, err, want)
		}
	}
}
