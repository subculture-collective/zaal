package deck

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"net/http"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
	"github.com/subculture-collective/zaal/control/preview"
)

const quickPath = "/api/me/deck/quick-add"
const quickCookie = "zaal_quick_add"

var errQuickLimit = errors.New("quick add limit reached")

func (h *Handler) quickAdd(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, message string) {
		_ = response.WriteJSON(w, code, map[string]string{"error": message})
	}
	u, err := h.user(r)
	if err != nil {
		fail(500, "Could not check your account.")
		return
	}
	if u == nil {
		fail(401, "Sign in to Zaal first.")
		return
	}
	if u.Role != auth.Streamer && u.Role != auth.Admin {
		fail(403, "Only channel owners can use quick add.")
		return
	}
	ctx := r.Context()
	cookie := http.Cookie{Name: quickCookie, Path: quickPath, Secure: true, HttpOnly: true, SameSite: http.SameSiteStrictMode}
	var data any
	switch r.Pattern {
	case "POST " + quickPath, "DELETE " + quickPath:
		// Keep the rolling window across both replacement and revocation.
		var digest []byte
		cookie.MaxAge = -1
		if r.Method == "POST" {
			var key [32]byte
			rand.Read(key[:])
			cookie.Value = "zq_" + base64.RawURLEncoding.EncodeToString(key[:])
			cookie.MaxAge = 365 * 24 * 60 * 60
			sum := sha256.Sum256([]byte(cookie.Value))
			digest = sum[:]
			data = map[string]string{"token": cookie.Value}
		}
		_, err = h.db.Exec(ctx, `INSERT INTO deck_quick_add(channel_id,token_hash) VALUES($1,$2)
 ON CONFLICT(channel_id) DO UPDATE SET token_hash=excluded.token_hash`, u.ID, digest)
		if err == nil {
			http.SetCookie(w, &cookie)
		}
	case "GET " + quickPath:
		var active, ready bool
		var value string
		if token, e := r.Cookie(quickCookie); e == nil {
			value = token.Value
		}
		sum := sha256.Sum256([]byte(value))
		err = h.db.QueryRow(ctx, `SELECT count(*) > 0, count(*) FILTER (WHERE token_hash=$2) > 0
 FROM deck_quick_add WHERE channel_id=$1 AND token_hash IS NOT NULL`, u.ID, sum[:]).Scan(&active, &ready)
		data = map[string]any{"active": active, "ready": ready, "channel": u.Name}
	case "POST " + quickPath + "/add":
		var body quickLink
		token, e := r.Cookie(quickCookie)
		if e != nil || !strings.HasPrefix(token.Value, "zq_") {
			fail(403, "Set up quick add in this browser first.")
			return
		}
		if !shelfBody(r, &body) || body.Channel != u.Name || (body.Shelf != "" && uuid.Validate(body.Shelf) != nil) {
			fail(400, "Check the channel and destination.")
			return
		}
		link, e := preview.ParseURL(body.URL)
		if e != nil || strings.ContainsAny(body.URL, " \t\r\n#") {
			fail(400, "Enter a public HTTP or HTTPS link without a fragment.")
			return
		}
		sum := sha256.Sum256([]byte(token.Value))
		err = pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
			return h.saveQuickLink(ctx, tx, u, body, normalized(link), sum[:])
		})
		if err == nil && body.Shelf == "" {
			h.Publish.DeckChanged(u.ID)
		}
	}
	switch {
	case errors.Is(err, errDeckAccess):
		fail(403, "Set up quick add again in this browser.")
	case errors.Is(err, errQuickLimit):
		fail(429, "Quick add allows 20 links a minute. Try again shortly.")
	case err != nil && !errors.Is(err, pgx.ErrNoRows) && !errors.Is(err, errActiveLink) && !errors.Is(err, errShelfFull):
		fail(500, "Could not complete quick add.")
	default:
		shelfReply(w, data, err)
	}
}

type quickLink struct {
	URL     string `json:"url"`
	Channel string `json:"channel"`
	Shelf   string `json:"shelf"`
}

func (h *Handler) saveQuickLink(ctx context.Context, tx pgx.Tx, u *auth.User, body quickLink, key string, hash []byte) error {
	// Lock in the same order as shelf and desk writes. Check the role
	// again here in case it changed while waiting on the channel.
	var channel string
	if err := tx.QueryRow(ctx, "SELECT name FROM users WHERE id=$1 AND name=$2 AND role IN ('streamer','admin') FOR NO KEY UPDATE", u.ID, body.Channel).Scan(&channel); err != nil {
		return err
	}
	if err := checkQuickLimit(ctx, tx, u.ID, hash); err != nil {
		return err
	}
	if body.Shelf == "" {
		if err := h.approveLinks(ctx, tx, u.ID, channel, u, []approvalLink{{URL: body.URL, Key: key}}); err != nil {
			return err
		}
	} else {
		var id string
		if err := tx.QueryRow(ctx, "SELECT id FROM deck_shelves WHERE id=$1 AND channel_id=$2", body.Shelf, u.ID).Scan(&id); err != nil {
			return err
		}
		if err := addShelfLink(ctx, tx, id, shelfLink{URL: body.URL}); err != nil {
			return err
		}
	}
	_, err := tx.Exec(ctx, `UPDATE deck_quick_add SET additions=array_prepend(clock_timestamp(),additions[1:19]) WHERE channel_id=$1`, u.ID)
	return err
}

// Lock the token through commit so a concurrent revoke or replacement cannot
// race an add. The channel lock orders writes. Only the last 20 successful
// adds matter, newest first, even if the owner has since changed tokens.
func checkQuickLimit(ctx context.Context, tx pgx.Tx, owner string, hash []byte) error {
	var allowed bool
	err := tx.QueryRow(ctx, `SELECT additions[20] IS NULL OR additions[20] <= clock_timestamp()-interval '1 minute'
 FROM deck_quick_add WHERE channel_id=$1 AND token_hash=$2 FOR UPDATE`, owner, hash).Scan(&allowed)
	if errors.Is(err, pgx.ErrNoRows) {
		return errDeckAccess
	}
	if err == nil && !allowed {
		return errQuickLimit
	}
	return err
}
