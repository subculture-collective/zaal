package deck

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json/v2"
	"errors"
	"mime"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
	"github.com/subculture-collective/zaal/control/preview"
)

const shelvesPath = "/api/channels/{channel}/shelves"

func (h *Handler) shelfRoutes(mux *http.ServeMux, protect *http.CrossOriginProtection) {
	for _, route := range []string{
		"GET " + shelvesPath, "POST " + shelvesPath, "POST " + shelvesPath + "/import",
		"GET " + shelvesPath + "/{shelf}", "DELETE " + shelvesPath + "/{shelf}",
		"POST " + shelvesPath + "/{shelf}/items", "DELETE " + shelvesPath + "/{shelf}/items/{item}",
		"POST " + shelvesPath + "/{shelf}/share", "DELETE " + shelvesPath + "/{shelf}/share",
		"POST " + shelvesPath + "/{shelf}/send",
	} {
		mux.Handle(route, protect.Handler(http.HandlerFunc(h.shelves)))
	}
	mux.Handle("POST /api/shelves/read", protect.Handler(http.HandlerFunc(h.readShare)))
}

var (
	errShelfInput = errors.New("invalid shelf input")
	errShelfFull  = errors.New("shelf full")
	errActiveLink = errors.New("duplicate active link")
)

type shelfItem struct {
	ID      string `json:"id,omitempty"`
	URL     string `json:"url"`
	Title   string `json:"title"`
	Segment string `json:"segment"`
	Notes   string `json:"notes"`
}

type shelf struct {
	ID     string      `json:"id,omitempty"`
	Name   string      `json:"name"`
	Shared bool        `json:"shared,omitempty"`
	Items  []shelfItem `json:"items"`
}

func shelfBody(r *http.Request, v any) bool {
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return media == "application/json" && json.UnmarshalRead(http.MaxBytesReader(nil, r.Body, 8192), v, json.RejectUnknownMembers(true)) == nil
}

func shareHash(r *http.Request) ([]byte, error) {
	var body struct {
		Token string `json:"token"`
	}
	if !shelfBody(r, &body) || len(body.Token) != 43 {
		return nil, pgx.ErrNoRows
	}
	hash := sha256.Sum256([]byte(body.Token))
	return hash[:], nil
}

// The share key travels in a URL fragment and then a JSON body, never in
// request paths or referrers. Readers need no account or channel identifier.
func (h *Handler) readShare(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx := r.Context()
	var s shelf
	hash, err := shareHash(r)
	if err == nil {
		err = pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
			if err := tx.QueryRow(ctx, "SELECT id,name FROM deck_shelves WHERE share_hash=$1 FOR SHARE", hash).Scan(&s.ID, &s.Name); err != nil {
				return err
			}
			return s.load(ctx, tx)
		})
	}
	s.ID = ""
	for i := range s.Items {
		s.Items[i].ID = ""
	}
	shelfReply(w, s, err)
}

func (s *shelf) load(ctx context.Context, tx pgx.Tx) error {
	rows, err := tx.Query(ctx, `SELECT id,url,coalesce(title,''),segment,notes FROM deck_shelf_items WHERE shelf_id=$1 ORDER BY position`, s.ID)
	if err != nil {
		return err
	}
	s.Items, err = pgx.CollectRows(rows, pgx.RowToStructByPos[shelfItem])
	return err
}

func shelfReply(w http.ResponseWriter, data any, err error) {
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		fail(404, "Shelf or link unavailable.")
	case errors.Is(err, errDeckAccess):
		fail(403, "Deck permission required.")
	case errors.Is(err, errShelfInput):
		fail(400, "Check the shelf name, link and notes.")
	case errors.Is(err, errShelfFull):
		fail(409, "A shelf holds up to 100 links.")
	case errors.Is(err, errActiveLink):
		fail(409, "A link is already pending or approved. No links were sent.")
	case err != nil:
		fail(500, "Could not access the shelf.")
	case data == nil:
		w.WriteHeader(204)
	default:
		_ = response.WriteJSON(w, 200, data)
	}
}

// Decode before locking the channel so a slow client cannot stall deck work.
type shelfRequest struct {
	name string
	hash []byte
	link shelfLink
	ids  []string
}

func (req *shelfRequest) decode(r *http.Request) error {
	switch r.Pattern {
	case "POST " + shelvesPath:
		var body struct {
			Name string `json:"name"`
		}
		if !shelfBody(r, &body) {
			return errShelfInput
		}
		req.name = strings.TrimSpace(body.Name)
		if req.name == "" || strings.ContainsRune(req.name, 0) || utf8.RuneCountInString(req.name) > 80 {
			return errShelfInput
		}
	case "POST " + shelvesPath + "/import":
		hash, err := shareHash(r)
		req.hash = hash
		return err
	case "POST " + shelvesPath + "/{shelf}/items":
		if !shelfBody(r, &req.link) {
			return errShelfInput
		}
	case "POST " + shelvesPath + "/{shelf}/send":
		var body struct {
			IDs []string `json:"ids"`
		}
		if !shelfBody(r, &body) || len(body.IDs) == 0 || len(body.IDs) > 100 {
			return errShelfInput
		}
		for _, id := range body.IDs {
			if uuid.Validate(id) != nil {
				return errShelfInput
			}
		}
		req.ids = body.IDs
	}
	return nil
}

func (h *Handler) shelves(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	u, err := h.user(r)
	if err != nil {
		shelfReply(w, nil, err)
		return
	}
	if u == nil {
		_ = response.WriteJSON(w, 401, map[string]string{"error": "Sign in first."})
		return
	}
	var req shelfRequest
	if err := req.decode(r); err != nil {
		shelfReply(w, nil, err)
		return
	}
	ctx := r.Context()
	var owner, channel string
	var data any
	send := len(req.ids) > 0
	err = pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		// Serialize writes with triage, desk reordering and AI permission changes.
		lock := " FOR NO KEY UPDATE"
		if r.Method == "GET" || r.Method == "HEAD" {
			lock = " FOR SHARE"
		}
		if err := tx.QueryRow(ctx, `SELECT id,name FROM users WHERE lower(name)=lower($1) AND role IN ('streamer','admin')`+lock, r.PathValue("channel")).Scan(&owner, &channel); err != nil {
			return err
		}
		canSend := true
		if owner != u.ID && u.Role != auth.Admin {
			err := tx.QueryRow(ctx, `SELECT can_triage FROM deck_helpers WHERE channel_id=$1 AND user_id=$2 AND can_curate FOR SHARE`, owner, u.ID).Scan(&canSend)
			if errors.Is(err, pgx.ErrNoRows) || (err == nil && send && !canSend) {
				return errDeckAccess
			}
			if err != nil {
				return err
			}
		}
		s := shelf{ID: r.PathValue("shelf")}
		if s.ID != "" {
			if uuid.Validate(s.ID) != nil {
				return pgx.ErrNoRows
			}
			if err := tx.QueryRow(ctx, `SELECT name,share_hash IS NOT NULL FROM deck_shelves WHERE channel_id=$1 AND id=$2`, owner, s.ID).Scan(&s.Name, &s.Shared); err != nil {
				return err
			}
		}
		switch r.Pattern {
		case "GET " + shelvesPath:
			rows, err := tx.Query(ctx, "SELECT id,name FROM deck_shelves WHERE channel_id=$1 ORDER BY created_at DESC,id", owner)
			if err != nil {
				return err
			}
			type summary struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			}
			list, err := pgx.CollectRows(rows, pgx.RowToStructByPos[summary])
			data = map[string]any{"shelves": list, "can_send": canSend}
			return err
		case "GET " + shelvesPath + "/{shelf}":
			data = &s
			return s.load(ctx, tx)
		case "POST " + shelvesPath:
			if err := tx.QueryRow(ctx, "INSERT INTO deck_shelves(channel_id,name) VALUES($1,$2) RETURNING id", owner, req.name).Scan(&s.ID); err != nil {
				return err
			}
			data = map[string]string{"id": s.ID}
		case "POST " + shelvesPath + "/import":
			id, err := importShelf(ctx, tx, owner, req.hash)
			data = map[string]string{"id": id}
			return err
		case "DELETE " + shelvesPath + "/{shelf}":
			_, err := tx.Exec(ctx, "DELETE FROM deck_shelves WHERE id=$1", s.ID)
			return err
		case "POST " + shelvesPath + "/{shelf}/share":
			var key [32]byte
			rand.Read(key[:])
			token := base64.RawURLEncoding.EncodeToString(key[:])
			hash := sha256.Sum256([]byte(token))
			_, err := tx.Exec(ctx, "UPDATE deck_shelves SET share_hash=$2 WHERE id=$1", s.ID, hash[:])
			data = map[string]string{"token": token}
			return err
		case "DELETE " + shelvesPath + "/{shelf}/share":
			_, err := tx.Exec(ctx, "UPDATE deck_shelves SET share_hash=NULL WHERE id=$1", s.ID)
			return err
		case "POST " + shelvesPath + "/{shelf}/items":
			return addShelfLink(ctx, tx, s.ID, req.link)
		case "DELETE " + shelvesPath + "/{shelf}/items/{item}":
			id := r.PathValue("item")
			if uuid.Validate(id) != nil {
				return pgx.ErrNoRows
			}
			return tx.QueryRow(ctx, "DELETE FROM deck_shelf_items WHERE shelf_id=$1 AND id=$2 RETURNING id", s.ID, id).Scan(&id)
		case "POST " + shelvesPath + "/{shelf}/send":
			return h.sendShelf(ctx, tx, owner, channel, u, s.ID, req.ids)
		}
		return nil
	})
	if err == nil && send {
		h.Publish.DeckChanged(owner)
	}
	shelfReply(w, data, err)
}

type shelfLink struct {
	URL     string `json:"url"`
	Notes   string `json:"notes"`
	Segment string `json:"segment"`
}

// The caller has locked the channel and verified this shelf belongs to it.
func addShelfLink(ctx context.Context, tx pgx.Tx, id string, link shelfLink) error {
	raw := strings.TrimSpace(link.URL)
	u, err := preview.ParseURL(raw)
	if err != nil || strings.ContainsAny(raw, " \t\r\n") || !validAnnotations(link.Notes, link.Segment) {
		return errShelfInput
	}
	result, err := tx.Exec(ctx, `INSERT INTO deck_shelf_items(shelf_id,position,url,normalized_url,segment,notes)
 SELECT $1,coalesce(max(position)+1,0),$2,$3,$4,$5 FROM deck_shelf_items WHERE shelf_id=$1 HAVING count(*)<100`,
		id, raw, normalized(u), strings.TrimSpace(link.Segment), strings.TrimSpace(link.Notes))
	if err == nil && result.RowsAffected() == 0 {
		return errShelfFull
	}
	return err
}

func importShelf(ctx context.Context, tx pgx.Tx, owner string, hash []byte) (string, error) {
	var source, name, id string
	if err := tx.QueryRow(ctx, "SELECT id,name FROM deck_shelves WHERE share_hash=$1 FOR SHARE", hash).Scan(&source, &name); err != nil {
		return "", err
	}
	if err := tx.QueryRow(ctx, "INSERT INTO deck_shelves(channel_id,name) VALUES($1,$2) RETURNING id", owner, name).Scan(&id); err != nil {
		return "", err
	}
	_, err := tx.Exec(ctx, `INSERT INTO deck_shelf_items(shelf_id,position,url,normalized_url,segment,notes,
 kind,title,description,extracted_text,publisher,author,thumbnail,published_at,duration_seconds)
 SELECT $1,position,url,normalized_url,segment,notes,
 kind,title,description,extracted_text,publisher,author,thumbnail,published_at,duration_seconds
 FROM deck_shelf_items WHERE shelf_id=$2`, id, source)
	return id, err
}
