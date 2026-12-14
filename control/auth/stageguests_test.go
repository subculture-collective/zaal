package auth_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/golang-jwt/jwt/v5"

	"github.com/subculture-collective/zaal/control/auth"
)

// A guest in the fake LiveKit room.
type roomGuest struct {
	role  string // the participant attribute
	mic   string // the microphone's track SID; none when empty
	muted bool
}

// fakeRoom is a LiveKit server with one room's participants. It checks the
// token of each call and records what was asked.
type fakeRoom struct {
	mu      sync.Mutex
	guests  map[string]*roomGuest
	calls   []string // "<method> <room> <identity>"
	failOn  string   // a method to answer 500 to
	removed []string
}

func (f *fakeRoom) seen() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

// put adds a participant to the room.
func (f *fakeRoom) put(identity string, g roomGuest) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.guests[identity] = &g
}

// get returns the participant with this identity, if they are in the room.
func (f *fakeRoom) get(identity string) (roomGuest, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	g, here := f.guests[identity]
	if !here {
		return roomGuest{}, false
	}
	return *g, true
}

// fail makes LiveKit answer 500 to a method, or to none with "".
func (f *fakeRoom) fail(method string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.failOn = method
}

func (f *fakeRoom) gone() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.removed...)
}

// startRoom starts the fake and returns the ws:// URL controld is given for it.
func startRoom(t *testing.T) (*fakeRoom, string) {
	t.Helper()
	f := &fakeRoom{guests: map[string]*roomGuest{}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		method := strings.TrimPrefix(r.URL.Path, "/twirp/livekit.RoomService/")
		var body struct {
			Room     string `json:"room"`
			Identity string `json:"identity"`
			TrackSID string `json:"track_sid"`
			Muted    bool   `json:"muted"`
		}
		raw, _ := io.ReadAll(r.Body)
		claims := jwt.MapClaims{}
		_, err := jwt.ParseWithClaims(strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "), claims,
			func(*jwt.Token) (any, error) { return []byte(stageSecret), nil },
			jwt.WithValidMethods([]string{"HS256"}), jwt.WithIssuer(stageKey), jwt.WithExpirationRequired())
		video, _ := claims["video"].(map[string]any)
		// LiveKit lets a call through only with room admin for the room it names.
		if err != nil || json.Unmarshal(raw, &body) != nil || len(video) != 2 || video["roomAdmin"] != true || video["room"] != body.Room {
			http.Error(w, `{"code":"permission_denied","msg":"no"}`, http.StatusForbidden)
			return
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		f.calls = append(f.calls, method+" "+body.Room+" "+body.Identity)
		if f.failOn == method {
			http.Error(w, `{"code":"internal","msg":"down"}`, http.StatusInternalServerError)
			return
		}
		g, here := f.guests[body.Identity]
		if body.Room != "alice" || !here {
			http.Error(w, `{"code":"not_found","msg":"participant does not exist"}`, http.StatusNotFound)
			return
		}
		switch method {
		case "GetParticipant":
			tracks := []map[string]any{{"sid": "TR_v", "type": "VIDEO", "source": "CAMERA"}}
			if g.mic != "" {
				tracks = append(tracks, map[string]any{"sid": g.mic, "type": "AUDIO", "source": "MICROPHONE", "muted": g.muted})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"identity": body.Identity, "attributes": map[string]string{"role": g.role}, "tracks": tracks})
		case "MutePublishedTrack":
			if body.TrackSID != g.mic || !body.Muted {
				http.Error(w, `{"code":"not_found","msg":"track"}`, http.StatusNotFound)
				return
			}
			g.muted = true
			_, _ = w.Write([]byte(`{}`))
		case "RemoveParticipant":
			delete(f.guests, body.Identity)
			f.removed = append(f.removed, body.Identity)
			_, _ = w.Write([]byte(`{}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	return f, "ws" + strings.TrimPrefix(server.URL, "http")
}

var guestIdentity = regexp.MustCompile(`^guest-[0-9a-f]{16}-[a-z2-7]{12}$`)

func TestStageGuestControls(t *testing.T) {
	room, url := startRoom(t)
	e := newEnv(t, func(cfg *auth.Config) {
		cfg.Stage = auth.StageConfig{URL: url, APIKey: stageKey, APISecret: []byte(stageSecret)}
	})
	alice, _ := e.as(t, "Alice", auth.Streamer)
	carol, _ := e.as(t, "Carol", auth.Admin)
	dave, _ := e.as(t, "Dave", auth.Streamer)
	viewer, _ := e.signUp(t, "viewer")
	anon := e.client(t)

	invite := func(host *client) string {
		t.Helper()
		got := host.post("/api/stage/invites", map[string]any{})
		expect(t, "invite", got, http.StatusCreated)
		return inviteLink.FindStringSubmatch(got.body["invite_url"].(string))[1]
	}
	join := func(invite, name string) string {
		t.Helper()
		got := e.client(t).post("/api/stage/join", map[string]string{"invite": invite, "name": name})
		expect(t, "join", got, http.StatusOK)
		return got.body["identity"].(string)
	}
	canJoin := func(invite string) int {
		return e.client(t).post("/api/stage/join", map[string]string{"invite": invite, "name": "Late"}).status
	}
	mute := func(c *client, roomName, identity string) reply {
		return c.post("/api/stage/rooms/"+roomName+"/guests/"+identity+"/mute", nil)
	}
	remove := func(c *client, roomName, identity string) reply {
		return c.do(http.MethodDelete, "/api/stage/rooms/"+roomName+"/guests/"+identity, nil)
	}

	first, second := invite(alice), invite(alice)
	bob, bea, cy := join(first, "Bob"), join(first, "Bea"), join(second, "Cyd")
	for _, id := range []string{bob, bea, cy} {
		if !guestIdentity.MatchString(id) {
			t.Fatalf("guest identity %q", id)
		}
		room.put(id, roomGuest{role: "guest", mic: "TR_" + id[len(id)-4:]})
	}
	// The same invite names the same invite in each identity; another invite does not.
	if bob[:22] != bea[:22] || bob[:22] == cy[:22] {
		t.Fatalf("identities %q %q %q do not name their invites", bob, bea, cy)
	}
	// The host, the mixer, a front-row viewer and an old-style guest are in the room too.
	room.put("user-1", roomGuest{role: "streamer", mic: "TR_host"})
	room.put("compositor", roomGuest{role: "compositor"})
	room.put("guest-abcdefghijkl", roomGuest{role: "guest", mic: "TR_old"})
	room.put("guest-0123456789abcdef-abcdefghijkl", roomGuest{role: "streamer", mic: "TR_odd"})

	t.Run("only the host may act, and only on their own room", func(t *testing.T) {
		before := len(room.seen())
		for _, c := range []struct {
			who    string
			client *client
			room   string
			status int
		}{
			{"signed out", anon, "alice", http.StatusUnauthorized},
			{"a viewer, in the host's room", viewer, "alice", http.StatusForbidden},
			// An admin has no say in another streamer's room.
			{"an admin, in another's room", carol, "alice", http.StatusForbidden},
			{"another streamer, in the host's room", dave, "alice", http.StatusForbidden},
			{"a streamer, in no room of theirs", alice, "carol", http.StatusForbidden},
			{"a streamer, in a room that is not a room", alice, "ALICE", http.StatusForbidden},
		} {
			expect(t, "mute: "+c.who, mute(c.client, c.room, bob), c.status)
			expect(t, "remove: "+c.who, remove(c.client, c.room, bob), c.status)
		}
		// A guest has no account, so cannot call the routes at all.
		expect(t, "a guest cannot mute", mute(e.client(t), "alice", bea), http.StatusUnauthorized)
		expect(t, "a guest cannot remove", remove(e.client(t), "alice", bea), http.StatusUnauthorized)
		// The refusals never reached LiveKit, and nobody was touched.
		if got := room.seen(); len(got) != before {
			t.Fatalf("LiveKit was called: %v", got[before:])
		}
		if len(room.gone()) != 0 || canJoin(first) != http.StatusOK {
			t.Fatal("a refused call changed the room or the invite")
		}
	})

	t.Run("only guests are targets", func(t *testing.T) {
		before := len(room.seen())
		for _, id := range []string{"user-1", "compositor", "guest-", "guest-abc", "alice", "guest-0123456789ABCDEF-abcdefghijkl"} {
			expect(t, "mute "+id, mute(alice, "alice", id), http.StatusBadRequest)
			expect(t, "remove "+id, remove(alice, "alice", id), http.StatusBadRequest)
		}
		if got := room.seen(); len(got) != before {
			t.Fatalf("LiveKit was called: %v", got[before:])
		}
		// An identity that looks like a guest's but LiveKit lists as the host is refused too.
		expect(t, "mute a look-alike", mute(alice, "alice", "guest-0123456789abcdef-abcdefghijkl"), http.StatusBadRequest)
		expect(t, "remove a look-alike", remove(alice, "alice", "guest-0123456789abcdef-abcdefghijkl"), http.StatusBadRequest)
		if len(room.gone()) != 0 {
			t.Fatal("removed a participant who is not a guest")
		}
		// Someone who is not in the room is not found.
		gone := "guest-" + strings.Repeat("0", 16) + "-abcdefghijkl"
		expect(t, "mute someone who left", mute(alice, "alice", gone), http.StatusNotFound)
		expect(t, "remove someone who left", remove(alice, "alice", gone), http.StatusNotFound)
	})

	t.Run("mute silences the microphone only", func(t *testing.T) {
		expect(t, "mute", mute(alice, "alice", bob), http.StatusNoContent)
		if b, _ := room.get(bob); !b.muted {
			t.Fatal("the microphone was not muted")
		}
		if b, _ := room.get(bea); b.muted {
			t.Fatal("the wrong microphone was muted")
		}
		want := "GetParticipant alice " + bob + "|MutePublishedTrack alice " + bob
		if got := strings.Join(room.seen()[len(room.seen())-2:], "|"); got != want {
			t.Fatalf("calls = %s", got)
		}
		// Already muted: no second call, and still a success.
		n := len(room.seen())
		expect(t, "mute again", mute(alice, "alice", bob), http.StatusNoContent)
		if len(room.seen()) != n+1 {
			t.Fatalf("calls = %v", room.seen()[n:])
		}
		// Muting does not remove: the guest stays and the invite still works.
		if _, here := room.get(bob); !here || canJoin(first) != http.StatusOK {
			t.Fatal("mute removed the guest or the invite")
		}
		room.put(cy, roomGuest{role: "guest"})
		expect(t, "no microphone", mute(alice, "alice", cy), http.StatusConflict)
		// An older guest, whose identity names no invite, can be muted.
		expect(t, "old guest", mute(alice, "alice", "guest-abcdefghijkl"), http.StatusNoContent)
		room.fail("MutePublishedTrack")
		expect(t, "LiveKit fails", mute(alice, "alice", bea), http.StatusBadGateway)
		room.fail("")
	})

	t.Run("remove disconnects the guest and revokes their invite", func(t *testing.T) {
		got := remove(alice, "alice", bob)
		expect(t, "remove", got, http.StatusOK)
		if got.body["invite_revoked"] != true || len(room.gone()) != 1 || room.gone()[0] != bob {
			t.Fatalf("reply %v, removed %v", got.body, room.gone())
		}
		// Bob cannot come back on the link, and nor can anyone else with it: Bea stays.
		if status := canJoin(first); status != http.StatusForbidden {
			t.Fatalf("the removed guest's invite works: %d", status)
		}
		if _, here := room.get(bea); !here {
			t.Fatal("another guest of that invite was removed")
		}
		// The host's other invite is untouched, and so is the guest who used it.
		if status := canJoin(second); status != http.StatusOK {
			t.Fatalf("another invite: %d", status)
		}
		if _, here := room.get(cy); !here {
			t.Fatal("a guest of another invite was removed")
		}
		// Gone now: a second remove is a 404, and the revoked invite stays revoked.
		expect(t, "remove twice", remove(alice, "alice", bob), http.StatusNotFound)
		// One guest of the same invite more: the invite is already gone, and the guest still goes.
		again := remove(alice, "alice", bea)
		expect(t, "remove the other guest", again, http.StatusOK)
		if again.body["invite_revoked"] != false {
			t.Fatalf("reply %v", again.body)
		}
		// An old guest, whose identity names no invite, goes and revokes nothing.
		old := remove(alice, "alice", "guest-abcdefghijkl")
		expect(t, "remove an old guest", old, http.StatusOK)
		if old.body["invite_revoked"] != false || canJoin(second) != http.StatusOK {
			t.Fatalf("reply %v", old.body)
		}
	})

	t.Run("an identity cannot revoke another streamer's invite", func(t *testing.T) {
		// A guest identity that names Dave's invite, in Alice's room: Alice removes the guest, but
		// revocation is limited to the caller's own invites.
		other := invite(dave)
		sum := sha256.Sum256([]byte(other))
		forged := "guest-" + hex.EncodeToString(sum[:8]) + "-abcdefghijkl"
		room.put(forged, roomGuest{role: "guest", mic: "TR_f"})
		got := remove(alice, "alice", forged)
		expect(t, "remove a forged identity", got, http.StatusOK)
		if got.body["invite_revoked"] != false || canJoin(other) != http.StatusOK {
			t.Fatal("removing a guest revoked another streamer's invite")
		}
	})

	t.Run("a failing LiveKit is reported, and the host can try again", func(t *testing.T) {
		id := join(second, "Dee")
		room.put(id, roomGuest{role: "guest", mic: "TR_dee"})
		room.fail("RemoveParticipant")
		expect(t, "LiveKit fails", remove(alice, "alice", id), http.StatusBadGateway)
		room.fail("")
		// The invite went first, so the guest cannot come back while the host retries.
		if canJoin(second) != http.StatusForbidden {
			t.Fatal("the invite still works after a removal that failed")
		}
		expect(t, "retry", remove(alice, "alice", id), http.StatusOK)
		if _, here := room.get(id); here {
			t.Fatal("the guest is still in the room")
		}
	})

	t.Run("the routes are refused from another site", func(t *testing.T) {
		got := alice.do(http.MethodDelete, "/api/stage/rooms/alice/guests/"+cy, nil, "Origin", "https://evil.example")
		expect(t, "cross-origin remove", got, http.StatusForbidden)
		got = alice.do(http.MethodPost, "/api/stage/rooms/alice/guests/"+cy+"/mute", nil, "Sec-Fetch-Site", "cross-site")
		expect(t, "cross-site mute", got, http.StatusForbidden)
		if _, here := room.get(cy); !here {
			t.Fatal("a cross-site call removed a guest")
		}
	})
}

func TestStageGuestControlsNotConfigured(t *testing.T) {
	e := newEnv(t)
	alice, _ := e.as(t, "Alice", auth.Streamer)
	id := "guest-" + strings.Repeat("0", 16) + "-abcdefghijkl"
	expect(t, "mute", alice.post("/api/stage/rooms/alice/guests/"+id+"/mute", nil), http.StatusServiceUnavailable)
	expect(t, "remove", alice.do(http.MethodDelete, "/api/stage/rooms/alice/guests/"+id, nil), http.StatusServiceUnavailable)
}
