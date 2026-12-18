package ipban

import (
	"crypto/hmac"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const proofHeader = "X-Zaal-Socket-Proof"
const checkPath = "/internal/ip-bans/send"

// Gateway verifies the upgrade itself. Centrifugo forwards just the signed
// server-side header on RPCs. Never copy a client's proof or HTTP credentials.
func (p *Policy) Gateway(addr string) (http.Handler, error) {
	host, _, err := net.SplitHostPort(addr)
	if err != nil || !net.ParseIP(host).IsLoopback() {
		return nil, errors.New("IP_BAN_GATEWAY must be a loopback host:port")
	}
	return &httputil.ReverseProxy{
		ErrorLog: log.New(io.Discard, "", 0),
		Rewrite: func(req *httputil.ProxyRequest) {
			req.SetURL(&url.URL{Scheme: "http", Host: addr})
			req.Out.URL.Path = "/connection/websocket"
			req.Out.URL.RawPath = ""
			req.Out.URL.RawQuery = ""
			h := req.Out.Header
			for name := range h {
				switch name {
				case "Origin", "Connection", "Upgrade", "Sec-Websocket-Key", "Sec-Websocket-Version", "Sec-Websocket-Protocol", "Sec-Websocket-Extensions":
				default:
					h.Del(name)
				}
			}
			if tag := p.tag(p.front.Verified(req.In)); tag != nil {
				h.Set(proofHeader, hex.EncodeToString(append(tag, p.mac("socket:", tag)...)))
			}
		},
	}, nil
}

// SendCheck is private to chatd. An unverifiable connection can still read
// chat and appeal, but cannot send messages.
func (p *Policy) SendCheck(mux *http.ServeMux, db *pgxpool.Pool) {
	mux.HandleFunc("POST "+checkPath, func(w http.ResponseWriter, r *http.Request) {
		proof, err := hex.DecodeString(r.Header.Get(proofHeader))
		if err != nil || len(proof) != 64 || !hmac.Equal(proof[32:], p.mac("socket:", proof[:32])) {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(allowed(r.Context(), db, proof[:32]))
	})
}

// CheckSend forwards only the gateway's handshake proof, never metadata
// from a chat token, user ID, or client-provided RPC payload.
func CheckSend(control string) func(*http.Request) int {
	client := &http.Client{Timeout: time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	return func(r *http.Request) int {
		proof := r.Header.Values(proofHeader)
		if len(proof) != 1 || len(proof[0]) != 128 {
			return http.StatusServiceUnavailable
		}
		req, err := http.NewRequestWithContext(r.Context(), "POST", control+checkPath, nil)
		if err != nil {
			return http.StatusServiceUnavailable
		}
		req.Header.Set(proofHeader, proof[0])
		res, err := client.Do(req)
		if err != nil {
			return http.StatusServiceUnavailable
		}
		defer func() { _ = res.Body.Close() }()
		return res.StatusCode
	}
}
