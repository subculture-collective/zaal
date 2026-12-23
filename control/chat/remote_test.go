package chat_test

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/centrifugal/centrifuge-go"
	"github.com/nats-io/nats.go"

	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

// remoteStack is a stack with a gateway set up as on another server: it reaches NATS on the
// listener of deploy/tv/nats-remote.conf and the chat service at its remote handler.
type remoteStack struct {
	*stack
	key       ed25519.PrivateKey
	pub       ed25519.PublicKey
	url       string // the remote gateway
	service   string // the remote handler's address
	websocket string // the NATS listener
}

func startRemote(ctx context.Context, t *testing.T, config chat.Config) *remoteStack {
	t.Helper()
	ports := freePorts(t, 3)
	conf, err := os.ReadFile("../../deploy/tv/nats-remote.conf")
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "nats.conf")
	if err := os.WriteFile(path, bytes.ReplaceAll(conf, []byte("127.0.0.1:4768"), []byte(ports[0])), 0o600); err != nil {
		t.Fatal(err)
	}
	r := &remoteStack{stack: startStackOn(ctx, t, config, "127.0.0.1", 1, 1, "--config", path), websocket: ports[0], service: ports[1]}
	r.pub, r.key, _ = ed25519.GenerateKey(nil)
	server := &http.Server{Addr: ports[1], Handler: r.stack.service.RemoteHandler(r.pub), ReadHeaderTimeout: time.Second}
	listener, err := net.Listen("tcp", ports[1])
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })

	der, err := x509.MarshalPKIXPublicKey(r.pub)
	if err != nil {
		t.Fatal(err)
	}
	start(t, absolute(t, binary(t, "CENTRIFUGO_BIN", "../../.tools/bin/centrifugo")), []string{
		"CENTRIFUGO_HTTP_SERVER_PORT=" + port(ports[2]),
		"CENTRIFUGO_CLIENT_TOKEN_ED25519_PUBLIC_KEY=" + string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der})),
		"CENTRIFUGO_CLIENT_TOKEN_AUDIENCE=zaal-chat-gateway",
		"CENTRIFUGO_RPC_PROXY_ENDPOINT=http://" + ports[1] + "/centrifugo/rpc",
		"CENTRIFUGO_CHANNEL_PROXY_SUBSCRIBE_ENDPOINT=http://" + ports[1] + "/centrifugo/subscribe",
		"CENTRIFUGO_CHANNEL_PROXY_SUB_REFRESH_ENDPOINT=http://" + ports[1] + "/centrifugo/sub_refresh",
		"CENTRIFUGO_BROKER_NATS_URL=ws://" + ports[0],
		"CENTRIFUGO_BROKER_NATS_PREFIX=remote",
	}, "--config", absolute(t, "../../deploy/chat/centrifugo.json"))
	waitFor(ctx, t, "the remote gateway", func() error {
		res, err := http.Get("http://" + ports[2] + "/health")
		if err == nil {
			_ = res.Body.Close()
		}
		return err
	})
	r.url = "ws://" + ports[2] + "/connection/websocket"
	return r
}

func absolute(t *testing.T, path string) string {
	t.Helper()
	path, err := filepath.Abs(path)
	if err != nil {
		t.Fatal(err)
	}
	return path
}

func (r *remoteStack) sign(t *testing.T, who account, channel string, expires time.Time) string {
	t.Helper()
	token, err := chattoken.SignRemote(r.key, chattoken.Proof{UserID: "user-" + who.name, Name: who.name, Role: who.role, Channel: channel}, expires)
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// join connects to the remote gateway with a token for the channel, and subscribes.
func (r *remoteStack) join(ctx context.Context, t *testing.T, who account, channel string, config centrifuge.Config) *member {
	t.Helper()
	m := &member{
		id: "user-" + who.name, name: who.name, channel: channel,
		inbox: make(chan delivery, 4*chat.HistorySize), batches: make(chan received, 256), events: make(chan chat.Event, 16),
	}
	if who.role != "" && config.Token == "" {
		config.Token = r.sign(t, who, channel, time.Now().Add(chattoken.TTL))
	}
	m.client = centrifuge.NewJsonClient(r.url, config)
	t.Cleanup(m.client.Close)
	if err := m.client.Connect(); err != nil {
		t.Fatal(err)
	}
	if err := subscribe(ctx, t, m.client, channel, func(sub *centrifuge.Subscription) {
		m.sub = sub
		sub.OnPublication(func(e centrifuge.PublicationEvent) { m.receive(t, e.Data, time.Now()) })
	}); err != nil {
		t.Fatalf("%s join %s remotely: %v", who.name, channel, err)
	}
	return m
}

func TestRemoteGateway(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	r := startRemote(ctx, t, unlimited)
	const channel = "chat:alice.hang"
	home := join(ctx, t, r.gateways[0], viewer("bob"), channel)
	mod := join(ctx, t, r.gateways[0], moderator("mod"), channel)
	carol := r.join(ctx, t, viewer("carol"), channel, centrifuge.Config{})
	reader := r.join(ctx, t, guest(), channel, centrifuge.Config{})

	// Messages from either side reach viewers of both, and the history is one.
	var sent []chat.Message
	for i, from := range []*member{home, carol, home, carol} {
		msg := from.send(ctx, t, fmt.Sprintf("message %d", i))
		if msg.User != from.name || msg.UserID != from.id {
			t.Errorf("%s sent %+v", from.name, msg)
		}
		sent = append(sent, msg)
		for _, to := range []*member{home, carol, reader} {
			if got := to.next(ctx, t); !reflect.DeepEqual(got.msg, msg) {
				t.Errorf("%s got %+v, want %+v", to.name, got.msg, msg)
			}
		}
	}
	for _, m := range []*member{home, carol, reader} {
		if got := m.history(ctx, t).Messages; !reflect.DeepEqual(got, sent) {
			t.Errorf("%s: history %+v, want %+v", m.name, got, sent)
		}
	}
	// So does moderation, and it holds for a viewer of the remote gateway.
	mod.rpc(ctx, t, "chat:delete", map[string]any{"id": sent[0].ID}, nil)
	mod.rpc(ctx, t, "chat:timeout", map[string]any{"user_id": carol.id, "seconds": 60}, nil)
	for _, m := range []*member{home, carol, reader} {
		if first, second := m.nextEvent(ctx, t), m.nextEvent(ctx, t); first.Type != "delete" || second.Type != "timeout" {
			t.Errorf("%s got %q and %q", m.name, first.Type, second.Type)
		}
	}
	carol.refused(ctx, t, "chat:send", map[string]any{"text": "still here"}, 426, "timed out")
	// The push that tells one account of a warning gets there too, though nobody may ask for it.
	pushes := make(chan string, 8)
	carol.client.OnPublication(func(e centrifuge.ServerPublicationEvent) { offer(pushes, e.Channel+" "+string(e.Data)) })
	mod.rpc(ctx, t, "chat:warn", map[string]any{"user_id": carol.id, "reason": "be kind"}, nil)
	select {
	case got := <-pushes:
		if want := `personal:#user-carol {"channel":"chat:alice.hang","type":"warning"}`; got != want {
			t.Errorf("carol was pushed %s, want %s", got, want)
		}
	case <-ctx.Done():
		t.Error("carol was not told of her warning")
	}
	if err := subscribe(ctx, t, reader.client, "personal:#"+carol.id, nil); err == nil {
		t.Error("a guest of the remote gateway subscribed to carol's own channel")
	}
	reader.refused(ctx, t, "chat:send", map[string]any{"text": "hi"}, 401, "sign in to send messages")

	// Neither kind of gateway takes the other's tokens.
	for name, c := range map[string]struct{ url, token string }{
		"a remote token at home": {r.gateways[0], r.sign(t, viewer("eve"), channel, time.Now().Add(time.Minute))},
		"a home token remotely":  {r.url, homeToken(t, "eve")},
	} {
		client := centrifuge.NewJsonClient(c.url, centrifuge.Config{Token: c.token})
		t.Cleanup(client.Close)
		gone := make(chan string, 1)
		client.OnDisconnected(func(e centrifuge.DisconnectedEvent) { gone <- e.Reason })
		_ = client.Connect()
		select {
		case reason := <-gone:
			if reason != "invalid token" {
				t.Errorf("%s was refused for %q", name, reason)
			}
		case <-time.After(5 * time.Second):
			t.Errorf("%s was accepted", name)
		}
	}
}

func homeToken(t *testing.T, name string) string {
	t.Helper()
	token, err := chattoken.Sign(secret, "user-"+name, chattoken.Identity{Name: name, Role: "admin"}, time.Now().Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	return token
}

// A connection outlives its first token, and then its calls must carry the newer proof.
func TestRemoteTokenRenewal(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	r := startRemote(ctx, t, unlimited)
	const channel = "chat:alice.hang"
	renewed := make(chan struct{}, 1)
	carol := r.join(ctx, t, viewer("carol"), channel, centrifuge.Config{
		// The second identity shows which of the two proofs a call went out with.
		Token: r.sign(t, viewer("carol"), channel, time.Now().Add(2*time.Second)),
		GetToken: func(centrifuge.ConnectionTokenEvent) (string, error) {
			defer offer(renewed, struct{}{})
			return chattoken.SignRemote(r.key, chattoken.Proof{UserID: "user-carol", Name: "carol2", Role: "viewer", Channel: channel}, time.Now().Add(time.Minute))
		},
	})
	select {
	case <-renewed:
	case <-ctx.Done():
		t.Fatal("the token was not renewed")
	}
	waitFor(ctx, t, "the new proof", func() error {
		if msg := carol.send(ctx, t, "hello"); msg.User != "carol2" {
			return fmt.Errorf("sent as %s", msg.User)
		}
		return nil
	})
}

// What whoever takes over a server with a gateway can do with what it reaches.
func TestStolenGateway(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	r := startRemote(ctx, t, unlimited)
	const channel = "chat:alice.hang"
	sent := join(ctx, t, r.gateways[0], viewer("bob"), channel).send(ctx, t, "hello")

	call := func(path, method, user string, meta, data map[string]any) (int, string) {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"client": "c", "user": user, "meta": meta, "method": method, "data": data})
		res, err := http.Post("http://"+r.service+path, "application/json", bytes.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		var reply struct {
			Error struct {
				Code    int
				Message string
			}
		}
		_ = json.NewDecoder(res.Body).Decode(&reply)
		if res.StatusCode != http.StatusOK {
			return res.StatusCode, ""
		}
		return reply.Error.Code, reply.Error.Message
	}
	proof := func(who account, in string, expires time.Time) map[string]any {
		return map[string]any{"proof": proofOf(t, r.sign(t, who, in, expires))}
	}
	soon := time.Now().Add(time.Minute)
	remove := map[string]any{"channel": channel, "id": sent.ID}
	say := map[string]any{"channel": channel, "text": "hi"}
	for _, tc := range []struct {
		name, method string
		meta, data   map[string]any
		want         int
	}{
		{"naming an admin", "chat:send", map[string]any{"name": "root", "role": "admin"}, say, 401},
		{"deleting as an admin it names", "chat:delete", map[string]any{"name": "root", "role": "admin"}, remove, 403},
		{"deleting with a moderator's proof", "chat:delete", proof(moderator("mod"), channel, soon), remove, 403},
		{"reading the audit log", "chat:audit", proof(admin("root"), channel, soon), nil, 403},
		{"changing the streamer's commands", "chat:commands", proof(account{"alice", "streamer"}, channel, soon), map[string]any{"channel": channel}, 403},
		{"a proof for another channel", "chat:send", proof(viewer("carol"), "chat:bob.hang", soon), say, 403},
		{"an old proof", "chat:send", proof(viewer("carol"), channel, time.Now().Add(-time.Minute)), say, 401},
		{"a connection token as a proof", "chat:send", map[string]any{"proof": r.sign(t, viewer("carol"), channel, soon)}, say, 401},
		{"a viewer's own proof", "chat:send", proof(viewer("carol"), channel, soon), say, 0},
	} {
		if got, message := call("/centrifugo/rpc", tc.method, "user-root", tc.meta, tc.data); got != tc.want {
			t.Errorf("%s: %d %q, want %d", tc.name, got, message, tc.want)
		}
	}
	if got, _ := call("/centrifugo/subscribe", "", "user-root", map[string]any{"name": "root", "role": "admin"}, nil); got != http.StatusNotFound {
		t.Errorf("authorizing a moderators' channel: %d, want 404", got)
	}

	// NATS: it hears the rooms, and nothing else, and says nothing.
	violations := make(chan string, 32)
	nc, err := nats.Connect("ws://"+r.websocket, nats.ErrorHandler(func(_ *nats.Conn, _ *nats.Subscription, err error) { violations <- err.Error() }))
	if err != nil {
		t.Fatal(err)
	}
	defer nc.Close()
	refused := func(what string) {
		t.Helper()
		_ = nc.Flush()
		select {
		case <-violations:
		case <-time.After(2 * time.Second):
			t.Errorf("%s was allowed", what)
		}
	}
	for _, subject := range []string{">", "mods.>", "events.>", "$JS.>", "$KV.>", "_INBOX.>", "*.alice.hang"} {
		if _, err := nc.Subscribe(subject, func(*nats.Msg) {}); err != nil {
			t.Fatal(err)
		}
		refused("hearing " + subject)
	}
	for _, subject := range []string{"chat.alice.hang", "centrifugo.control", "events.alice", "$JS.API.INFO"} {
		if err := nc.Publish(subject, []byte("{}")); err != nil {
			t.Fatal(err)
		}
		refused("publishing to " + subject)
	}
	if other, err := nats.Connect("ws://local:@" + r.websocket); err == nil {
		other.Close()
		t.Error("the listener let a gateway in as a local service")
	}
}

// proofOf takes the proof out of a connection token, as a gateway can.
func proofOf(t *testing.T, token string) string {
	t.Helper()
	var claims struct {
		Meta struct {
			Proof string `json:"proof"`
		} `json:"meta"`
	}
	data, err := base64.RawURLEncoding.DecodeString(strings.Split(token, ".")[1])
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &claims); err != nil || strings.Count(claims.Meta.Proof, ".") != 2 {
		t.Fatalf("claims %s: %v", data, err)
	}
	return claims.Meta.Proof
}
