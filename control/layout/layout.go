package layout

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// Limits on what one person can store. A desk has a few dozen panels at most, and nobody needs
// more layouts than fit in a short menu.
const (
	maxLayouts = 20
	maxPanels  = 40
	maxName    = 40
	maxWidth   = 4
	maxBody    = 16 << 10
)

// key names a layout, a panel or a preset. Panel names come from the web app's catalogue.
var key = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)

// Doc is everything the desk stores: the saved layouts and the one that is open. Active is a
// saved layout's ID or a preset's, as "preset:<id>".
type Doc struct {
	Active  string   `json:"active"`
	Layouts []Layout `json:"layouts"`
}

// Layout is a named arrangement of panels. Base is the preset it started from, which Reset
// returns it to.
type Layout struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Base   string  `json:"base"`
	Panels []Panel `json:"panels"`
}

// Panel is one panel in the order it shows, with its width in quarters of the desk.
type Panel struct {
	ID    string `json:"id"`
	Width int    `json:"width"`
}

func (d *Doc) valid() bool {
	if len(d.Layouts) > maxLayouts || len(d.Active) > 60 {
		return false
	}
	if d.Active != "" && !key.MatchString(strings.TrimPrefix(d.Active, "preset:")) {
		return false
	}
	ids := map[string]bool{}
	for i := range d.Layouts {
		l := &d.Layouts[i]
		l.Name = strings.TrimSpace(l.Name)
		if !key.MatchString(l.ID) || ids[l.ID] || l.Name == "" || utf8.RuneCountInString(l.Name) > maxName ||
			(l.Base != "" && !key.MatchString(l.Base)) || len(l.Panels) > maxPanels {
			return false
		}
		ids[l.ID] = true
		panels := map[string]bool{}
		for _, p := range l.Panels {
			if !key.MatchString(p.ID) || panels[p.ID] || p.Width < 1 || p.Width > maxWidth {
				return false
			}
			panels[p.ID] = true
		}
	}
	return true
}

type handler struct {
	db   *pgxpool.Pool
	user func(*http.Request) (*auth.User, error)
}

// Routes serves the signed-in person's layouts. PUT replaces the whole document, which keeps
// the store simple: the desk always holds all of it.
func Routes(public *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) {
	h := handler{db, user}
	public.HandleFunc("GET /api/desk/layouts", h.get)
	public.Handle("PUT /api/desk/layouts", http.NewCrossOriginProtection().Handler(http.HandlerFunc(h.put)))
}

func (h handler) signedIn(w http.ResponseWriter, r *http.Request) *auth.User {
	w.Header().Set("Cache-Control", "private, no-store")
	user, err := h.user(r)
	if err != nil {
		w.WriteHeader(500)
		return nil
	}
	if user == nil {
		w.WriteHeader(401)
	}
	return user
}

func (h handler) get(w http.ResponseWriter, r *http.Request) {
	user := h.signedIn(w, r)
	if user == nil {
		return
	}
	var raw []byte
	err := h.db.QueryRow(r.Context(), "SELECT doc FROM desk_layouts WHERE user_id=$1", user.ID).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		// Nothing saved yet: the desk shows its default.
		_ = response.WriteJSON(w, 200, Doc{Layouts: []Layout{}})
		return
	}
	if err != nil {
		w.WriteHeader(500)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(raw)
}

func (h handler) put(w http.ResponseWriter, r *http.Request) {
	user := h.signedIn(w, r)
	if user == nil {
		return
	}
	var doc Doc
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if dec.Decode(&doc) != nil || !doc.valid() {
		w.WriteHeader(400)
		return
	}
	if doc.Layouts == nil {
		doc.Layouts = []Layout{}
	}
	// Store what was checked, not the bytes that came in.
	var buf bytes.Buffer
	if err := json.NewEncoder(&buf).Encode(doc); err != nil {
		w.WriteHeader(500)
		return
	}
	_, err := h.db.Exec(r.Context(), `INSERT INTO desk_layouts (user_id, doc) VALUES ($1, $2)
 ON CONFLICT (user_id) DO UPDATE SET doc=$2, updated_at=now()`, user.ID, buf.String())
	if err != nil {
		w.WriteHeader(500)
		return
	}
	w.WriteHeader(204)
}
