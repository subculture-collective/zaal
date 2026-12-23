package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/subculture-collective/zaal/control/health"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

type chatMethod uint8

const (
	methodSend chatMethod = iota + 1 // Zero means unknown.
	methodTools
	methodHistory
	methodReplay
	methodModerate
	methodCard
	methodUser
	methodScreening
	methodNuke
	methodPending
	methodAudit
	methodCommands
	methodModerators
	methodWarning
	methodRecord
	methodRaid
	methodCatches
	methodAppeal
	methodInbox
	methodScreenTest
	methodActivity
	methodFigures
)

var methods = map[string]chatMethod{
	"chat:appeal":     methodAppeal,
	"chat:appeals":    methodInbox,
	"chat:catches":    methodCatches,
	"chat:note":       methodModerate,
	"chat:record":     methodRecord,
	"chat:raidmode":   methodRaid,
	"chat:moderators": methodModerators,
	"chat:warn":       methodModerate,
	"chat:warning":    methodWarning,
	"chat:ack":        methodWarning,
	"chat:tools":      methodTools,
	"chat:send":       methodSend,
	"chat:history":    methodHistory,
	"chat:replay":     methodReplay,
	"chat:delete":     methodModerate,
	"chat:timeout":    methodModerate,
	"chat:ban":        methodModerate,
	"chat:unban":      methodModerate,
	"chat:slow":       methodModerate,
	"chat:approve":    methodModerate,
	"chat:reject":     methodModerate,
	"chat:links":      methodModerate,
	"chat:followers":  methodModerate,
	"chat:emoteonly":  methodModerate,
	"chat:delay":      methodModerate,
	"chat:clear":      methodModerate,

	"chat:nuke_preview": methodNuke,
	"chat:nuke_confirm": methodNuke,

	"chat:card":       methodCard,
	"chat:user":       methodUser,
	"chat:screening":  methodScreening,
	"chat:screentest": methodScreenTest,
	"chat:pending":    methodPending,
	"chat:audit":      methodAudit,
	"chat:activity":   methodActivity,
	"chat:figures":    methodFigures,
	"chat:commands":   methodCommands,
}

// Centrifugo's proxy protocol: https://centrifugal.dev/docs/server/proxy
type proxyReply struct {
	Result any         `json:"result,omitempty"`
	Error  *proxyError `json:"error,omitempty"`
}

type proxyError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcRequest struct {
	// User and Meta come from the connection token the gateway verified. Both
	// are empty for a guest.
	User string `json:"user"`
	// Client is the connection, which tells guests apart.
	Client string `json:"client"`
	Meta   struct {
		chattoken.Identity
		// Proof is all that a remote gateway's word is taken for; see RemoteHandler.
		Proof string `json:"proof"`
	} `json:"meta"`
	Method string `json:"method"`
	Data   struct {
		moderation
		Commands *commands `json:"commands"`
		Text     string    `json:"text"`
		// Name asks chat:card for a user by name, as a mention gives it.
		Name   string `json:"name"`
		Action string `json:"action"`
		// Kind filters a channel's activity log.
		Kind string `json:"kind"`
		// ReplyTo is the message chat:send answers.
		ReplyTo string `json:"reply_to"`
		// Rules updates channel screening. Omit it to read the current rules.
		Rules   *screeningRules `json:"rules"`
		Phrase  string          `json:"phrase"`
		Preview string          `json:"preview"`
		// FromMS, ToMS and After ask chat:replay for a stretch of time; chat:figures takes
		// the first two.
		FromMS int64  `json:"from_ms"`
		ToMS   int64  `json:"to_ms"`
		After  uint64 `json:"after"`
		// Tool carries the owner action for chat:tools.
		Tool toolRequest `json:"tool"`
	} `json:"data"`
}

// caller is who made a call. A guest has no ID.
type caller struct {
	id, name, role string
	roomGrant      string
	createdMS      int64
	// vip marks a caller the channel's streamer trusts: some limits pass them by, and they
	// moderate nothing.
	vip bool
	// checked is whether controld answered for this call; verified, whether the
	// account's email address is confirmed.
	checked, verified bool
	// remote marks a call through a remote gateway, which moderates nothing.
	remote bool
	ruleID string // Set only by SendAutomation, never from gateway metadata.
}

func (c caller) moderator() bool {
	return c.id != "" && (c.roomGrant != "" || c.role == "moderator" || c.role == "admin")
}

func (c caller) admin() bool {
	return c.id != "" && c.role == "admin"
}

// Error codes in refused calls. Application codes must be in 400-1999.
const (
	codeBadRequest     = 400
	codeSignIn         = 401
	codeForbidden      = 403
	codeNotFound       = 404
	codeEmoteOnly      = 415 // emote-only chat
	codeBlocked        = 422
	codeBanned         = 425
	codeTimedOut       = 426
	codeFollowRequired = 427
	codeFollowWait     = 428
	codeTooFast        = 429 // rate limit or slow mode
	codeScreened       = 430
	codeWarned         = 431
	codeUnverified     = 432 // the channel asks for a confirmed email address
)

// refusal is why the service will not carry out a call. The gateway passes it
// to the caller only.
type refusal struct {
	code   int
	reason string
}

func (r *refusal) Error() string { return r.reason }

// The largest request replaces screening rules with both term lists full. This
// matches the gateway's own limit on a client message.
const maxRequestBytes = 64 << 10

// Handler serves the endpoints the Centrifugo gateways call. It trusts the user
// named in a request, so only the gateways may be able to reach it.
func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", health.Handler)
	mux.HandleFunc("POST /centrifugo/rpc", s.rpc)
	mux.HandleFunc("POST /centrifugo/subscribe", s.authorizeMods(false))
	mux.HandleFunc("POST /centrifugo/sub_refresh", s.authorizeMods(true))
	return mux
}

// rpc handles the calls clients make over their WebSocket.
func (s *Service) rpc(w http.ResponseWriter, r *http.Request) {
	s.serveRPC(w, r, func(req *rpcRequest) (caller, error) {
		from := caller{id: req.User, name: req.Meta.Name, role: req.Meta.Role}
		if from.name == "" {
			from = caller{}
		}
		return from, nil
	})
}

// serveRPC carries out a call for whoever identify says made it.
func (s *Service) serveRPC(w http.ResponseWriter, r *http.Request, identify func(*rpcRequest) (caller, error)) {
	receivedAt := time.Now()
	var req rpcRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxRequestBytes)).Decode(&req); err != nil {
		reply(w, proxyReply{Error: &proxyError{codeBadRequest, "invalid request"}})
		return
	}
	from, err := identify(&req)
	var refused *refusal
	if errors.As(err, &refused) {
		countCall(req.Method, strconv.Itoa(refused.code))
		reply(w, proxyReply{Error: &proxyError{refused.code, refused.reason}})
		return
	}

	var data any
	method := methods[req.Method]
	if method == methodSend && s.checkSend != nil {
		switch s.checkSend(r) {
		case http.StatusNoContent:
		case http.StatusForbidden:
			reply(w, proxyReply{Error: &proxyError{codeForbidden, "Chat sending is temporarily restricted on this network. Appeal at info@subcult.tv"}})
			return
		default:
			reply(w, proxyReply{Error: &proxyError{503, "Network check unavailable. Try reconnecting."}})
			return
		}
	}
	switch method {
	case methodInbox, methodRaid, methodRecord, methodModerate, methodNuke, methodPending, methodHistory, methodSend, methodUser:
		s.grantRoom(r.Context(), &from, req.Data.Channel)
	}
	switch method {
	case methodRaid:
		data, err = s.raidMode(r.Context(), from, req.Data.Channel, req.Data.On, receivedAt)
	case methodRecord:
		data, err = s.recordForCard(r.Context(), from, req.Data.Channel, req.Data.UserID)
	case methodWarning:
		data, err = s.warning(r.Context(), req.Data.Channel, from, req.Method == "chat:ack", req.Data.ID, receivedAt)
	case methodModerators:
		data, err = s.manageModerators(r.Context(), from, req.Data.Channel, req.Data.Action, req.Data.Name, receivedAt)
	case methodTools:
		data, err = s.manageTools(r.Context(), req.Data.Channel, from, req.Data.Tool, receivedAt)
	case methodSend:
		data, err = s.send(r.Context(), req.Data.Channel, from, req.Data.Text, req.Data.ReplyTo, receivedAt)
	case methodCommands:
		data, err = s.commandSettings(r.Context(), req.Data.Channel, from, req.Data.Commands)
	case methodHistory:
		data, err = s.recent(r.Context(), req.Data.Channel, from)
		// The live client reads history after subscription and on reconnect.
		if err == nil && from.id != "" {
			s.watch(r.Context(), Message{Channel: req.Data.Channel, UserID: from.id, ReceivedAtMS: receivedAt.UnixMilli()}, "arrival", "")
		}
	case methodReplay:
		data, err = s.replay(r.Context(), req.Data.Channel, req.Data.FromMS, req.Data.ToMS, req.Data.After)
	case methodModerate:
		data, err = s.moderate(r.Context(), strings.TrimPrefix(req.Method, channelPrefix), from, req.Data.moderation, receivedAt)
	case methodCard:
		// A guest has no account, so their connection stands in.
		key := cmp.Or(req.User, "client "+req.Client)
		data, err = s.card(r.Context(), req.Data.Channel, key, req.Data.UserID, req.Data.Name, receivedAt)
	case methodUser:
		data, err = s.userHistory(r.Context(), from, req.Data.UserID)
	case methodPending:
		data, err = s.review(r.Context(), req.Data.Channel, from)
	case methodNuke:
		data, err = s.nuke(r.Context(), from, req.Method, req.Data.Channel, req.Data.Phrase, req.Data.Preview, receivedAt)
	case methodAppeal:
		data, err = s.myAppeals(r.Context(), req.Data.Channel, from, req.Data.Text, req.Data.Action == "submit", receivedAt)
	case methodInbox:
		if req.Data.Action == "" {
			data, err = s.appealInbox(r.Context(), req.Data.Channel, from)
		} else {
			data, err = s.decideAppeal(r.Context(), from, req.Data.moderation, req.Data.Action, req.Data.Text, receivedAt)
		}
	case methodCatches:
		data, err = s.recentCatches(r.Context(), req.Data.Channel, from)
	case methodScreening:
		data, err = s.screening(r.Context(), req.Data.Channel, from, req.Data.Rules, receivedAt)
	case methodScreenTest:
		data, err = s.testScreening(r.Context(), req.Data.Channel, from, req.Data.Text)
	case methodAudit:
		data, err = s.auditLog(r.Context(), from, req.Data.Before)
	case methodActivity:
		data, err = s.channelActivity(r.Context(), from, req.Data.Channel, req.Data.Kind, req.Data.Before)
	case methodFigures:
		data, err = s.channelFigures(r.Context(), from, req.Data.Channel, req.Data.FromMS, req.Data.ToMS)
	default:
		err = &refusal{codeBadRequest, "unknown method"}
	}

	switch {
	case errors.As(err, &refused):
		countCall(req.Method, strconv.Itoa(refused.code))
		reply(w, proxyReply{Error: &proxyError{refused.code, refused.reason}})
	case err != nil:
		countCall(req.Method, "error")
		// The gateway turns this into a temporary "internal server error".
		log.Printf("%s: %v", req.Method, err)
		http.Error(w, "chat unavailable", http.StatusInternalServerError)
	default:
		countCall(req.Method, "ok")
		reply(w, proxyReply{Result: map[string]any{"data": data}})
	}
}

// grantRoom gives a caller the moderator rights or the VIP role that controld says they hold
// in the channel.
func (s *Service) grantRoom(ctx context.Context, from *caller, channel string) {
	stream, _ := streamFor(channel)
	owner := ownerOf(stream)
	if owner == "" || stream != owner+".hang" || s.control == nil || from.id == "" || from.moderator() {
		return
	}
	result, err := s.control.moderators(ctx, owner, from.id, "check", "")
	from.createdMS = result.CreatedMS
	from.vip = err == nil && result.VIP
	from.checked, from.verified = err == nil, result.Verified
	if err == nil && result.Allowed && !from.remote {
		from.roomGrant = channel
	}
}

func reply(w http.ResponseWriter, body proxyReply) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(body); err != nil {
		log.Printf("write reply: %v", err)
	}
}
