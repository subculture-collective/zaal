package livekit

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// call is what the fake LiveKit saw.
type call struct {
	path   string
	body   map[string]any
	claims jwt.MapClaims
}

// fakeLiveKit answers each RoomService method with reply (a status and a body)
// and records the calls, after checking the token with the shared secret.
func fakeLiveKit(t *testing.T, status int, reply string) (Admin, *[]call) {
	t.Helper()
	var seen []call
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		claims := jwt.MapClaims{}
		_, err := jwt.ParseWithClaims(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), claims,
			func(*jwt.Token) (any, error) { return secret, nil },
			jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer("key"), jwt.WithExpirationRequired())
		if err != nil || r.Method != http.MethodPost || r.Header.Get("Content-Type") != "application/json" {
			http.Error(w, `{"code":"unauthenticated","msg":"no"}`, http.StatusUnauthorized)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		body := map[string]any{}
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Errorf("body %q: %v", raw, err)
		}
		seen = append(seen, call{path: r.URL.Path, body: body, claims: claims})
		w.WriteHeader(status)
		_, _ = w.Write([]byte(reply))
	}))
	t.Cleanup(server.Close)
	return Admin{Client: server.Client(), APIURL: server.URL, APIKey: "key", APISecret: secret}, &seen
}

func TestAdminToken(t *testing.T) {
	token, err := AdminToken("key", secret, "alice", time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	claims := jwt.MapClaims{}
	if _, err := jwt.ParseWithClaims(token, claims, func(*jwt.Token) (any, error) { return secret, nil },
		jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired()); err != nil {
		t.Fatal(err)
	}
	video := claims["video"].(map[string]any)
	// Room admin for one room, and nothing else: it cannot join, publish or list rooms.
	if len(video) != 2 || video["room"] != "alice" || video["roomAdmin"] != true || claims["iss"] != "key" {
		t.Fatalf("claims = %v", claims)
	}
	if _, has := claims["sub"]; has {
		t.Fatalf("an admin token has no participant: %v", claims)
	}
	exp, _ := claims.GetExpirationTime()
	if left := time.Until(exp.Time); left <= 0 || left > time.Minute {
		t.Fatalf("lasts %v", left)
	}
	if _, err := AdminToken("key", secret[:31], "alice", time.Minute); err == nil {
		t.Error("signed with a short secret")
	}
	if _, err := AdminToken("key", secret, "", time.Minute); err == nil {
		t.Error("signed for no room")
	}
}

func TestParticipant(t *testing.T) {
	// As LiveKit 1.13 answers: protobuf names, enums by name, cut short.
	admin, seen := fakeLiveKit(t, http.StatusOK, `{"sid":"PA_1","identity":"guest-1","name":"Bob",
		"attributes":{"role":"guest"},
		"tracks":[{"sid":"TR_v","type":"VIDEO","source":"CAMERA","muted":false},
			{"sid":"TR_a","type":"AUDIO","source":"MICROPHONE","muted":true}]}`)
	info, err := admin.Participant(t.Context(), "alice", "guest-1")
	if err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 1 {
		t.Fatalf("%d calls", len(*seen))
	}
	got := (*seen)[0]
	if got.path != "/twirp/livekit.RoomService/GetParticipant" || len(got.body) != 2 ||
		got.body["room"] != "alice" || got.body["identity"] != "guest-1" {
		t.Fatalf("call = %+v", got)
	}
	video := got.claims["video"].(map[string]any)
	if video["room"] != "alice" || video["roomAdmin"] != true {
		t.Fatalf("token = %v", got.claims)
	}
	mic, ok := info.Microphone()
	if info.Identity != "guest-1" || info.Attributes["role"] != "guest" || !ok || mic.SID != "TR_a" || !mic.Muted || len(info.Tracks) != 2 {
		t.Fatalf("info = %+v", info)
	}

	// Enums as numbers read the same, and a participant with no microphone has none.
	admin, _ = fakeLiveKit(t, http.StatusOK, `{"identity":"guest-2","tracks":[{"sid":"TR_v","source":1}]}`)
	info, err = admin.Participant(t.Context(), "alice", "guest-2")
	if _, ok := info.Microphone(); err != nil || ok || info.Tracks[0].Source != "CAMERA" {
		t.Fatalf("info = %+v, %v", info, err)
	}
}

func TestMuteAndRemove(t *testing.T) {
	admin, seen := fakeLiveKit(t, http.StatusOK, `{}`)
	if err := admin.MuteTrack(t.Context(), "alice", "guest-1", "TR_a"); err != nil {
		t.Fatal(err)
	}
	if err := admin.Remove(t.Context(), "alice", "guest-1"); err != nil {
		t.Fatal(err)
	}
	if len(*seen) != 2 {
		t.Fatalf("%d calls", len(*seen))
	}
	mute, remove := (*seen)[0], (*seen)[1]
	if mute.path != "/twirp/livekit.RoomService/MutePublishedTrack" || len(mute.body) != 4 ||
		mute.body["room"] != "alice" || mute.body["identity"] != "guest-1" ||
		mute.body["track_sid"] != "TR_a" || mute.body["muted"] != true {
		t.Fatalf("mute = %+v", mute)
	}
	if remove.path != "/twirp/livekit.RoomService/RemoveParticipant" || len(remove.body) != 2 ||
		remove.body["room"] != "alice" || remove.body["identity"] != "guest-1" {
		t.Fatalf("remove = %+v", remove)
	}
	for _, c := range *seen {
		if video := c.claims["video"].(map[string]any); video["room"] != "alice" || video["roomAdmin"] != true || len(video) != 2 {
			t.Errorf("%s: token = %v", c.path, c.claims)
		}
	}
}

func TestRefusals(t *testing.T) {
	admin, _ := fakeLiveKit(t, http.StatusNotFound, `{"code":"not_found","msg":"participant does not exist"}`)
	err := admin.Remove(t.Context(), "alice", "guest-1")
	if err == nil || !NotFound(err) || !strings.Contains(err.Error(), "participant does not exist") {
		t.Fatalf("err = %v", err)
	}
	if _, err := admin.Participant(t.Context(), "alice", "guest-1"); !NotFound(err) {
		t.Fatalf("err = %v", err)
	}

	admin, _ = fakeLiveKit(t, http.StatusUnauthorized, `{"code":"unauthenticated","msg":"permissions denied"}`)
	if err := admin.MuteTrack(t.Context(), "alice", "guest-1", "TR_a"); err == nil || NotFound(err) {
		t.Fatalf("err = %v", err)
	}

	// A wrong secret is refused by the server, which checks the token.
	admin, _ = fakeLiveKit(t, http.StatusOK, `{}`)
	admin.APISecret = []byte("another secret of at least 32 bytes!")
	if err := admin.Remove(t.Context(), "alice", "guest-1"); err == nil {
		t.Fatal("a token with another secret was accepted")
	}

	// A server that cannot be reached, and one that answers nonsense.
	admin, _ = fakeLiveKit(t, http.StatusOK, `not json`)
	if _, err := admin.Participant(t.Context(), "alice", "guest-1"); err == nil {
		t.Fatal("no error for a bad reply")
	}
	admin.APIURL = "http://127.0.0.1:1"
	if err := admin.Remove(t.Context(), "alice", "guest-1"); err == nil || NotFound(err) {
		t.Fatalf("err = %v", err)
	}
}
