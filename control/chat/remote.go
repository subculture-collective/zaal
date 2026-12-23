package chat

import (
	"crypto/ed25519"
	"net/http"

	"github.com/subculture-collective/zaal/control/health"
	"github.com/subculture-collective/zaal/control/internal/chattoken"
)

// What a viewer does in a chat room. Everything else moderates or manages a channel, and the
// page connects whoever does that to a gateway at home.
var remoteMethods = map[string]bool{
	"chat:ack":     true,
	"chat:appeal":  true,
	"chat:card":    true,
	"chat:history": true,
	"chat:replay":  true,
	"chat:send":    true,
	"chat:warning": true,
}

// RemoteHandler serves the gateways on servers that are not ours. Unlike Handler it does not
// trust the user a request names, since whoever takes over such a server could name anyone: a
// call counts as a user's only with the proof that controld signed for them, in the one channel
// it was signed for, and it never moderates. Without a proof it is a guest's.
func (s *Service) RemoteHandler(key ed25519.PublicKey) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", health.Handler)
	mux.HandleFunc("POST /centrifugo/rpc", func(w http.ResponseWriter, r *http.Request) {
		s.serveRPC(w, r, func(req *rpcRequest) (caller, error) { return remoteCaller(key, req) })
	})
	return mux
}

func remoteCaller(key ed25519.PublicKey, req *rpcRequest) (caller, error) {
	if !remoteMethods[req.Method] {
		return caller{}, &refusal{codeForbidden, "not available on this gateway"}
	}
	// chat:card tells callers apart by this when they have no account.
	req.User = ""
	if req.Meta.Proof == "" {
		return caller{}, nil
	}
	who, err := chattoken.CheckProof(key, req.Meta.Proof)
	if err != nil {
		return caller{}, &refusal{codeSignIn, "your chat sign-in has expired"}
	}
	if who.Channel != req.Data.Channel {
		return caller{}, &refusal{codeForbidden, "signed in to another channel's chat"}
	}
	req.User = who.UserID
	from := caller{id: who.UserID, name: who.Name, role: who.Role, remote: true}
	if from.moderator() {
		from.role = "viewer"
	}
	return from, nil
}
