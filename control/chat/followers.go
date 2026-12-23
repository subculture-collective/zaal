package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// MaxFollowerAge bounds how long followers-only chat can ask viewers to have followed.
const MaxFollowerAge = 90 * 24 * time.Hour

// Follows tells when a user followed a channel, by the channel's streamer's name in lower case.
// The chat service has no accounts of its own; controld keeps the follows.
type Follows interface {
	FollowedAt(ctx context.Context, channel, userID string) (at time.Time, following bool, err error)
}

// followCacheTime is how long a follow found is trusted, so an unfollow counts within it. One
// not found is asked again each time, so a new follow counts at once.
const followCacheTime = time.Minute

// FollowClient asks controld's internal API, GET /internal/follows/{channel}/{user}.
type FollowClient struct {
	base   string
	client *http.Client
	mu     sync.Mutex
	found  map[string]followed
}

type followed struct {
	at, until time.Time
}

// NewFollowClient asks the internal API at base, such as http://127.0.0.1:4485.
func NewFollowClient(base string) *FollowClient {
	return &FollowClient{
		base:   strings.TrimSuffix(base, "/"),
		client: &http.Client{Timeout: 2 * time.Second},
		found:  map[string]followed{},
	}
}

// FollowedAt implements Follows.
func (c *FollowClient) FollowedAt(ctx context.Context, channel, userID string) (time.Time, bool, error) {
	key, now := channel+" "+userID, time.Now()
	c.mu.Lock()
	hit, ok := c.found[key]
	c.mu.Unlock()
	if ok && now.Before(hit.until) {
		return hit.at, true, nil
	}
	endpoint := c.base + "/internal/follows/" + url.PathEscape(channel) + "/" + url.PathEscape(userID)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return time.Time{}, false, err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return time.Time{}, false, fmt.Errorf("ask for a follow: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	switch resp.StatusCode {
	case http.StatusNotFound:
		return time.Time{}, false, nil
	case http.StatusOK:
	default:
		return time.Time{}, false, fmt.Errorf("ask for a follow: %s", resp.Status)
	}
	var body struct {
		FollowedAt time.Time `json:"followed_at"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return time.Time{}, false, fmt.Errorf("read a follow: %w", err)
	}
	c.mu.Lock()
	// Kept small: the expired entries go once there are many.
	if len(c.found) >= 10_000 {
		for k, v := range c.found {
			if !now.Before(v.until) {
				delete(c.found, k)
			}
		}
	}
	c.found[key] = followed{at: body.FollowedAt, until: now.Add(followCacheTime)}
	c.mu.Unlock()
	return body.FollowedAt, true, nil
}

func followersKey(stream string) string { return "followers." + stream }

// ownerOf is the name of the streamer whose channel the stream is, in lower case: alice for
// alice.hang. Other streams have none.
func ownerOf(stream string) string {
	name, ok := strings.CutSuffix(stream, ".hang")
	if !ok || strings.Contains(name, ".") {
		return ""
	}
	return strings.ToLower(name)
}

// exempt is whether followers-only chat lets the caller send anyway: moderators, admins and
// the channel's streamer.
func exempt(stream string, from caller) bool {
	owner := ownerOf(stream)
	return from.moderator() || (owner != "" && strings.ToLower(from.name) == owner)
}

// setFollowers turns followers-only chat on, for those who followed at least seconds ago (0 is
// any follower), or off.
func (s *Service) setFollowers(ctx context.Context, stream string, args moderation, event *Event) error {
	on := args.On != nil && *args.On
	event.FollowersOnly = &on
	if !on {
		if err := s.state.Delete(ctx, followersKey(stream)); err != nil {
			return fmt.Errorf("turn followers-only chat off: %w", err)
		}
		return s.publishMode(ctx, stream, false)
	}
	most := int(MaxFollowerAge / time.Second)
	if args.Seconds < 0 || args.Seconds > most {
		return &refusal{codeBadRequest, fmt.Sprintf("seconds must be 0 to %d", most)}
	}
	if s.follows == nil {
		return &refusal{codeBadRequest, "followers-only chat is not set up on this service"}
	}
	if ownerOf(stream) == "" {
		return &refusal{codeBadRequest, "this channel has no streamer to follow"}
	}
	event.FollowersSeconds = &args.Seconds
	if _, err := s.state.Put(ctx, followersKey(stream), strconv.AppendInt(nil, int64(args.Seconds), 10)); err != nil {
		return fmt.Errorf("turn followers-only chat on: %w", err)
	}
	return s.publishMode(ctx, stream, false)
}

// followersMode is whether followers-only chat is on and for how long a follow.
func (s *Service) followersMode(ctx context.Context, stream string) (on bool, seconds int, err error) {
	value, on, err := s.mode(ctx, stream, false)
	if err != nil || !on {
		return false, 0, err
	}
	return true, int(value), nil
}

// followed is whether the caller may count as following under followers-only chat, and since
// when. The streamer, moderators, admins and VIPs count as following with no time; a guest does
// not follow.
func (s *Service) followed(ctx context.Context, stream string, from caller) (following bool, at time.Time, err error) {
	if exempt(stream, from) || from.vip {
		return true, time.Time{}, nil
	}
	if s.follows == nil || from.id == "" {
		return false, time.Time{}, nil
	}
	at, following, err = s.follows.FollowedAt(ctx, ownerOf(stream), from.id)
	return following, at, err
}

// checkFollowers refuses a message under followers-only chat from someone who has not followed
// for long enough.
func (s *Service) checkFollowers(ctx context.Context, stream string, from caller, now time.Time) error {
	unchecked := errors.New("followers-only chat cannot check follows")
	on, seconds, err := s.followersMode(ctx, stream)
	if err != nil {
		return errors.Join(unchecked, err)
	}
	if !on {
		return nil
	}
	following, at, err := s.followed(ctx, stream, from)
	if err != nil {
		return errors.Join(unchecked, err)
	}
	return followerAdmission(on, seconds, following, at, now)
}

func followerAdmission(on bool, seconds int, following bool, at, now time.Time) error {
	wait := time.Duration(0)
	if !at.IsZero() {
		wait = at.Add(time.Duration(seconds) * time.Second).Sub(now)
	}
	switch {
	case !on:
		return nil
	case !following:
		return &refusal{codeFollowRequired, "followers-only chat: follow the channel to chat"}
	case wait > 0:
		return &refusal{codeFollowWait, "followers-only chat: you can chat in " + roundUp(wait)}
	}
	return nil
}

// followersRoom fills in followers-only chat for the caller. A follow that cannot be checked
// reads as followed, so that history still loads; sending checks again.
func (s *Service) followersRoom(ctx context.Context, stream string, from caller, now time.Time, room *Room) {
	room.Following = true
	if !room.FollowersOnly {
		return
	}
	following, at, err := s.followed(ctx, stream, from)
	if err != nil {
		log.Printf("chat: followers-only chat in %s: %v", stream, err)
		following, at = true, time.Time{}
	}
	room.Following = following
	if following && !at.IsZero() {
		room.FollowedMS = max(1, now.Sub(at).Milliseconds())
	}
}
