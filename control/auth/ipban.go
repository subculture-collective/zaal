package auth

import (
	"net/http"

	"github.com/subculture-collective/zaal/control/internal/ipban"
)

func (s *Service) restrict(next http.HandlerFunc) http.HandlerFunc {
	if s.cfg.IPBans == nil {
		return next
	}
	return func(w http.ResponseWriter, r *http.Request) {
		switch s.cfg.IPBans.Check(r, s.db) {
		case http.StatusNoContent:
			next(w, r)
		case http.StatusForbidden:
			writeError(w, 403, "temporarily restricted on this network. For help or appeal, email info@subcult.tv")
		default:
			writeError(w, 503, "network check unavailable. For help, email info@subcult.tv")
		}
	}
}

func (s *Service) banRoutes(mux *http.ServeMux) {
	const path = "/api/admin/ip-bans"
	admin := s.require(Admin)
	mux.Handle("GET "+path, admin(func(w http.ResponseWriter, r *http.Request) {
		if s.cfg.IPBans == nil {
			writeJSON(w, 200, map[string]bool{"enabled": false})
			return
		}
		bans, err := ipban.Active(r.Context(), s.db)
		if err != nil {
			writeError(w, 503, "could not list bans")
			return
		}
		writeJSON(w, 200, map[string]any{"enabled": true, "bans": bans})
	}))
	if s.cfg.IPBans == nil {
		return
	}
	mux.Handle("POST "+path+"/preview", admin(func(w http.ResponseWriter, r *http.Request) {
		var in struct {
			Address, Reason string
			Minutes         int
		}
		if !decode(w, r, &in) {
			return
		}
		b, err := s.cfg.IPBans.Preview(r, s.db, UserFrom(r.Context()).ID, in.Address, in.Reason, in.Minutes)
		if err == ipban.ErrInvalid {
			writeError(w, 400, "choose a different exact public address, a listed reason and 5–1440 minutes")
			return
		}
		if err != nil {
			writeError(w, 503, "preview unavailable")
			return
		}
		writeJSON(w, 200, map[string]any{"preview": b,
			"scope":   "Blocks registration, sign-in (including verification and reset links), display name changes and sending chat across all channels, even in existing sessions. Reading chat, help and appeals stay available.",
			"warning": "Everyone sharing this address will be affected. A household, school or mobile network may share it. The address can change."})
	}))
	mux.Handle("POST "+path+"/confirm", admin(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ ID string }
		if !decode(w, r, &in) {
			return
		}
		b, err := s.cfg.IPBans.Confirm(r, s.db, UserFrom(r.Context()).ID, in.ID)
		if err != nil {
			writeError(w, 409, "could not apply ban. Check active bans and preview again")
			return
		}
		writeJSON(w, 201, b)
	}))
	mux.Handle("POST "+path+"/revoke", admin(func(w http.ResponseWriter, r *http.Request) {
		var in struct{ ID string }
		if !decode(w, r, &in) {
			return
		}
		if err := ipban.Revoke(r.Context(), s.db, in.ID, UserFrom(r.Context()).ID); err != nil {
			writeError(w, 409, "could not lift active ban")
			return
		}
		w.WriteHeader(204)
	}))
}
