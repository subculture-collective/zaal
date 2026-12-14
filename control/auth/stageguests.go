package auth

import (
	"context"
	"encoding/hex"
	"log"
	"net/http"
	"regexp"
	"time"

	"github.com/subculture-collective/zaal/control/internal/livekit"
)

// The host of a Stage room can mute a guest's microphone and remove a guest,
// through LiveKit's admin API. Who may do it is decided here, and LiveKit is
// only asked after:
//
//   - the caller is signed in as a streamer or an admin, and
//   - the room in the path is their own (stageRoom of their name), so an admin
//     has no more say in someone else's room than any other account, and
//   - the target is a guest of that room: its identity is one controld made
//     for a guest, and LiveKit lists it in the room with the role guest. The
//     host themselves, the compositor and front-row viewers are never targets.
//
// Every call to LiveKit carries a token that grants room admin for that one
// room (livekit.AdminToken), so a bug here could not reach another room.

// inviteIDBytes is how much of an invite's SHA-256 a guest's identity carries.
const inviteIDBytes = 8

// guestIdentity is the identity of a guest, as newGuestIdentity makes it. A
// guest who joined before invites were named has only the random part.
var guestIdentity = regexp.MustCompile(`^guest-(?:([0-9a-f]{16})-)?[a-z2-7]{12}$`)

// parseGuestIdentity says whether identity is a guest's, and which invite let
// them in: the first bytes of its hash, or nil for an older guest.
func parseGuestIdentity(identity string) (invite []byte, ok bool) {
	m := guestIdentity.FindStringSubmatch(identity)
	if m == nil {
		return nil, false
	}
	if m[1] == "" {
		return nil, true
	}
	invite, err := hex.DecodeString(m[1])
	return invite, err == nil && len(invite) == inviteIDBytes
}

// hosts reports whether u is the host of room: a streamer or admin, in their
// own room.
func hosts(u *User, room string) bool {
	return u != nil && (u.Role == Streamer || u.Role == Admin) && room == stageRoom(u.Name)
}

// guestFor answers the guest in the caller's room that the path names. It
// writes the refusal and returns false when the caller is not the room's
// host, the identity is not a guest's, LiveKit is not set up or cannot be
// reached, or the guest is not in the room.
func (s *Service) guestFor(w http.ResponseWriter, r *http.Request) (room, identity string, info livekit.Info, ok bool) {
	u := UserFrom(r.Context())
	room, identity = r.PathValue("room"), r.PathValue("identity")
	if !hosts(u, room) {
		writeError(w, http.StatusForbidden, "only the host of a stage can mute or remove its guests")
		return "", "", info, false
	}
	if _, guest := parseGuestIdentity(identity); !guest {
		writeError(w, http.StatusBadRequest, "only guests can be muted or removed")
		return "", "", info, false
	}
	if !s.stageReady(w) {
		return "", "", info, false
	}
	info, err := s.stageAdmin().Participant(r.Context(), room, identity)
	switch {
	case livekit.NotFound(err):
		writeError(w, http.StatusNotFound, "that guest is not on your stage")
		return "", "", info, false
	case err != nil:
		s.stageDown(w, "look up stage guest", err)
		return "", "", info, false
	case info.Attributes["role"] != string(livekit.Guest):
		writeError(w, http.StatusBadRequest, "only guests can be muted or removed")
		return "", "", info, false
	}
	return room, identity, info, true
}

// stageAdminClient reaches LiveKit's API, which answers on the same host as
// its signalling.
var stageAdminClient = &http.Client{Timeout: 5 * time.Second}

func (s *Service) stageAdmin() livekit.Admin {
	apiURL, _ := livekit.APIURL(s.cfg.Stage.URL) // StageConfig.check accepted the URL
	return livekit.Admin{Client: stageAdminClient, APIURL: apiURL, APIKey: s.cfg.Stage.APIKey, APISecret: s.cfg.Stage.APISecret}
}

// stageDown answers when LiveKit cannot do what was asked.
func (s *Service) stageDown(w http.ResponseWriter, what string, err error) {
	log.Printf("auth: %s: %v", what, err)
	writeError(w, http.StatusBadGateway, "the stage server did not answer; try again")
}

// muteStageGuest mutes a guest's microphone. The guest is told, and may
// unmute themselves, as on a call. A guest who is already muted stays so.
func (s *Service) muteStageGuest(w http.ResponseWriter, r *http.Request) {
	room, identity, info, ok := s.guestFor(w, r)
	if !ok {
		return
	}
	mic, has := info.Microphone()
	if !has {
		writeError(w, http.StatusConflict, "that guest has no microphone on stage")
		return
	}
	if !mic.Muted {
		if err := s.stageAdmin().MuteTrack(r.Context(), room, identity, mic.SID); err != nil {
			s.stageDown(w, "mute stage guest", err)
			return
		}
	}
	log.Printf("auth: user %s muted guest %s in %s", UserFrom(r.Context()).ID, identity, room)
	w.WriteHeader(http.StatusNoContent)
}

// removeStageGuest disconnects a guest and revokes the invite they joined
// with, so the link no longer admits anyone. Other guests who joined with the
// same link stay on stage. The invite goes first: if LiveKit then fails, the
// host can try again, and the guest cannot have come back meanwhile.
func (s *Service) removeStageGuest(w http.ResponseWriter, r *http.Request) {
	room, identity, _, ok := s.guestFor(w, r)
	if !ok {
		return
	}
	u := UserFrom(r.Context())
	revoked, err := s.revokeGuestInvite(r.Context(), u.ID, identity)
	if err != nil {
		s.internal(w, "revoke the invite of a stage guest", err)
		return
	}
	if err := s.stageAdmin().Remove(r.Context(), room, identity); err != nil && !livekit.NotFound(err) {
		s.stageDown(w, "remove stage guest", err)
		return
	}
	log.Printf("auth: user %s removed guest %s from %s, revoked the invite: %t", u.ID, identity, room, revoked)
	writeJSON(w, http.StatusOK, map[string]bool{"invite_revoked": revoked})
}

// revokeGuestInvite deletes the invite of userID that the guest came in on,
// and says whether there was one: not for a guest from before identities named
// their invite, or after the invite expired and was pruned.
func (s *Service) revokeGuestInvite(ctx context.Context, userID, identity string) (bool, error) {
	id, _ := parseGuestIdentity(identity)
	if id == nil {
		return false, nil
	}
	tag, err := s.db.Exec(ctx, "DELETE FROM stage_invites WHERE user_id = $1 AND substring(token_hash from 1 for $2::int) = $3",
		userID, inviteIDBytes, id)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}
