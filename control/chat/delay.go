package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

// Chat delay holds viewers' messages back for a few seconds, so that a moderator can remove one
// before anyone else sees it. A held-back message is logged at once, with the time it is due, and
// every path that reads the logs for viewers leaves it out until then. The batch that carries it
// to the channel waits in memory, where a deletion takes it out as from any other batch. Those
// who moderate the channel get it at once, on mods:<stream>, which the gateways let only them
// subscribe to (authorizeMods).

// DelaySeconds are the delays a channel can have; 0 is off.
var DelaySeconds = []int{0, 2, 4, 6}

const (
	// Channel mods:<stream> is NATS subject mods.<stream>.
	modsPrefix  = "mods:"
	modsSubject = "mods."
	// modsTTL is how long a gateway trusts that someone may read a mods channel before it asks
	// again, so that a revoked grant cannot survive on an open socket.
	modsTTL = time.Minute
)

func delayKey(stream string) string { return "delay." + stream }

// delay is how long the channel holds viewers' messages back.
func (s *Service) delay(ctx context.Context, stream string) (time.Duration, error) {
	seconds, _, err := s.get(ctx, delayKey(stream))
	return time.Duration(seconds) * time.Second, err
}

// setDelay sets the channel's chat delay. Messages already waiting keep the time they had.
func (s *Service) setDelay(ctx context.Context, stream string, seconds int, event *Event) error {
	if !slices.Contains(DelaySeconds, seconds) {
		return &refusal{codeBadRequest, "seconds must be 0, 2, 4 or 6"}
	}
	event.DelaySeconds = &seconds
	if _, err := s.state.Put(ctx, delayKey(stream), strconv.AppendInt(nil, int64(seconds), 10)); err != nil {
		return fmt.Errorf("set chat delay: %w", err)
	}
	return s.publish(stream, event)
}

// waiting reports whether the delay still holds the message back from viewers at now.
func (m Message) waiting(now time.Time) bool { return m.ReleaseAtMS > now.UnixMilli() }

// publishEarly gives the channel's moderators a message that viewers do not have yet.
func (s *Service) publishEarly(stream string, msg Message) {
	data, err := json.Marshal(Batch{Type: "batch", Channel: msg.Channel, Messages: []Message{msg}})
	if err == nil {
		err = s.nc.Publish(modsSubject+stream, data)
	}
	if err != nil {
		// They still get it with everyone else.
		log.Printf("chat: publish message %s to moderators: %v", msg.ID, err)
	}
}

// withdraw erases messages that a time-out, ban or clear removed while the delay still held
// them back. No viewer saw them, so cards and the replay beside recordings must not show them
// either. The sender's own log keeps them for moderators, as with any time-out.
func (s *Service) withdraw(ctx context.Context, stream string, removed []Message) error {
	var errs []error
	for _, msg := range removed {
		if msg.ReleaseAtMS == 0 {
			continue
		}
		errs = append(errs, s.eraseReplay(ctx, stream, msg.ID))
		if subject, ok := cardSubjectFor(stream, msg.User, msg.UserID); ok {
			carded, _, err := find(ctx, s.cards, subject, msg.ID)
			if err == nil {
				err = erase(ctx, s.cards, carded)
			}
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// subscribeRequest is what a gateway asks before it subscribes a client to a mods channel, and
// again when the subscription's time is up.
type subscribeRequest struct {
	User    string             `json:"user"`
	Meta    chattoken.Identity `json:"meta"`
	Channel string             `json:"channel"`
}

// authorizeMods answers a gateway's subscribe and sub-refresh proxy calls for mods channels:
// the channel's moderators, admins and streamer may read one.
func (s *Service) authorizeMods(refresh bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var req subscribeRequest
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequestBytes)).Decode(&req); err != nil {
			reply(w, proxyReply{Error: &proxyError{codeBadRequest, "invalid request"}})
			return
		}
		from := caller{id: req.User, name: req.Meta.Name, role: req.Meta.Role}
		if from.name == "" {
			from = caller{}
		}
		stream, ok := strings.CutPrefix(req.Channel, modsPrefix)
		if ok && from.id != "" {
			s.grantRoom(r.Context(), &from, channelPrefix+stream)
		}
		switch {
		case ok && from.id != "" && exempt(stream, from):
			reply(w, proxyReply{Result: map[string]any{"expire_at": time.Now().Add(modsTTL).Unix()}})
		case refresh:
			reply(w, proxyReply{Result: map[string]any{"expired": true}})
		default:
			reply(w, proxyReply{Error: &proxyError{codeForbidden, "only moderators can do that"}})
		}
	}
}
