package livekit

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

// adminTokenTTL is how long the token of one admin call lasts. Each call signs
// its own.
const adminTokenTTL = time.Minute

// Admin calls LiveKit's server API as its admin of one room at a time. Every
// call carries a token signed with the API secret and granting room admin for
// that room only, so a call cannot reach another room even if its caller
// asks. The API is the RoomService:
// https://docs.livekit.io/reference/server/server-apis/#roomservice-apis
type Admin struct {
	Client *http.Client
	// APIURL is http(s)://host, from APIURL.
	APIURL    string
	APIKey    string
	APISecret []byte
}

// AdminToken signs a token that lets its holder administer room: list, mute
// and remove its participants. It grants nothing else and nothing in any other
// room.
func AdminToken(apiKey string, secret []byte, room string, ttl time.Duration) (string, error) {
	if len(secret) < MinSecretBytes {
		return "", errors.New("livekit: API secret too short")
	}
	if room == "" {
		return "", errors.New("livekit: admin token needs a room")
	}
	now := time.Now()
	return jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"iss":   apiKey,
		"nbf":   now.Add(-10 * time.Second).Unix(),
		"exp":   now.Add(ttl).Unix(),
		"video": map[string]any{"room": room, "roomAdmin": true},
	}).SignedString(secret)
}

// Error is a refusal from LiveKit's API. Twirp answers a JSON body with a
// `code` such as "not_found" and a `msg`.
type Error struct {
	Method string
	Status int
	Code   string
	Msg    string
}

func (e *Error) Error() string {
	return fmt.Sprintf("livekit: %s: %d %s: %s", e.Method, e.Status, e.Code, e.Msg)
}

// NotFound reports whether err says the room or the participant does not exist.
func NotFound(err error) bool {
	var e *Error
	return errors.As(err, &e) && (e.Status == http.StatusNotFound || e.Code == "not_found")
}

// call posts body as JSON to one RoomService method and decodes the JSON reply
// into out, if there is one.
func (a Admin) call(ctx context.Context, room, method string, body, out any) error {
	token, err := AdminToken(a.APIKey, a.APISecret, room, adminTokenTTL)
	if err != nil {
		return err
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.APIURL+"/twirp/livekit.RoomService/"+method, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := a.Client.Do(req)
	if err != nil {
		return fmt.Errorf("livekit: %s: %w", method, err)
	}
	defer resp.Body.Close()
	reply, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("livekit: %s: %w", method, err)
	}
	if resp.StatusCode != http.StatusOK {
		e := &Error{Method: method, Status: resp.StatusCode}
		_ = json.Unmarshal(reply, e)
		return e
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(reply, out); err != nil {
		return fmt.Errorf("livekit: %s: %w", method, err)
	}
	return nil
}

// UnmarshalJSON reads Twirp's error body, {"code": "...", "msg": "..."}.
func (e *Error) UnmarshalJSON(data []byte) error {
	var body struct {
		Code string `json:"code"`
		Msg  string `json:"msg"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return err
	}
	e.Code, e.Msg = body.Code, body.Msg
	return nil
}

// Track is one published track of a participant, as LiveKit reports it.
type Track struct {
	SID    string
	Source string // "CAMERA", "MICROPHONE", "SCREEN_SHARE" or "SCREEN_SHARE_AUDIO"
	Muted  bool
}

// Info is a participant in a room, as LiveKit reports it.
type Info struct {
	Identity   string
	Attributes map[string]string
	Tracks     []Track
}

// enumName reads a protobuf enum that LiveKit writes as its name ("MICROPHONE")
// or, in some versions, its number.
type enumName struct{ string }

var sourceNames = []string{"UNKNOWN", "CAMERA", "MICROPHONE", "SCREEN_SHARE", "SCREEN_SHARE_AUDIO"}

func (e *enumName) UnmarshalJSON(data []byte) error {
	var n int
	if err := json.Unmarshal(data, &n); err == nil {
		if n < 0 || n >= len(sourceNames) {
			e.string = "UNKNOWN"
		} else {
			e.string = sourceNames[n]
		}
		return nil
	}
	return json.Unmarshal(data, &e.string)
}

// Participant returns who is in room with this identity: NotFound when no one.
// https://docs.livekit.io/reference/server/server-apis/#getparticipant
func (a Admin) Participant(ctx context.Context, room, identity string) (Info, error) {
	var reply struct {
		Identity   string            `json:"identity"`
		Attributes map[string]string `json:"attributes"`
		Tracks     []struct {
			SID    string   `json:"sid"`
			Source enumName `json:"source"`
			Muted  bool     `json:"muted"`
		} `json:"tracks"`
	}
	if err := a.call(ctx, room, "GetParticipant", identityBody(room, identity), &reply); err != nil {
		return Info{}, err
	}
	info := Info{Identity: reply.Identity, Attributes: reply.Attributes}
	for _, t := range reply.Tracks {
		info.Tracks = append(info.Tracks, Track{SID: t.SID, Source: t.Source.string, Muted: t.Muted})
	}
	return info, nil
}

// Microphone returns the participant's microphone track, if they publish one.
func (i Info) Microphone() (Track, bool) {
	for _, t := range i.Tracks {
		if t.Source == "MICROPHONE" {
			return t, true
		}
	}
	return Track{}, false
}

// MuteTrack mutes a published track of the participant. They are told, and
// may unmute themselves.
// https://docs.livekit.io/reference/server/server-apis/#mutepublishedtrack
func (a Admin) MuteTrack(ctx context.Context, room, identity, trackSID string) error {
	return a.call(ctx, room, "MutePublishedTrack", muteBody(room, identity, trackSID), nil)
}

// Remove disconnects the participant from the room. Their client is told it
// was removed. LiveKit lets anyone with a valid token join again.
// https://docs.livekit.io/reference/server/server-apis/#removeparticipant
func (a Admin) Remove(ctx context.Context, room, identity string) error {
	return a.call(ctx, room, "RemoveParticipant", identityBody(room, identity), nil)
}

// identityBody is the request body of GetParticipant and RemoveParticipant, a
// RoomParticipantIdentity. The fields are the protobuf names.
func identityBody(room, identity string) map[string]string {
	return map[string]string{"room": room, "identity": identity}
}

// muteBody is the request body of MutePublishedTrack that mutes one track.
func muteBody(room, identity, trackSID string) map[string]any {
	return map[string]any{"room": room, "identity": identity, "track_sid": trackSID, "muted": true}
}
