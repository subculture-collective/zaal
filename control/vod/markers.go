package vod

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/response"
)

const (
	maxMarkerDescription = 140
	// A stream's markers are all listed at once, and each is resolved against storage.
	maxMarkers = 100
)

// Markers serves the moments a streamer or moderator marks while live. A marker
// is a chapter: RunChapters finds its place in the recording, as for a deck's.
type Markers struct {
	DB   *pgxpool.Pool
	User func(*http.Request) (*auth.User, error)
	// Since is when the stream now live began, and false when it is not live.
	Since func(ctx context.Context, broadcast string) (time.Time, bool, error)
}

type marker struct {
	At          time.Time `json:"at"`
	Description string    `json:"description"`
}

// Routes adds GET and POST /api/channel/markers. Both take the caller's own
// channel unless they name one the caller moderates.
func (m Markers) Routes(mux *http.ServeMux) {
	protect := http.NewCrossOriginProtection()
	mux.Handle("GET /api/channel/markers", http.HandlerFunc(m.list))
	mux.Handle("POST /api/channel/markers", protect.Handler(http.HandlerFunc(m.add)))
}

func markerError(w http.ResponseWriter, status int, reason string) {
	_ = response.WriteJSON(w, status, map[string]string{"error": reason})
}

func markerFailed(w http.ResponseWriter, err error) {
	log.Printf("vod markers: %v", err)
	markerError(w, http.StatusInternalServerError, "Markers are unavailable.")
}

// authorize returns the channel's owner and name, if the caller may mark it.
func (m Markers) authorize(w http.ResponseWriter, r *http.Request, channel string) (string, string, bool) {
	w.Header().Set("Cache-Control", "no-store")
	u, err := m.User(r)
	if err != nil {
		markerFailed(w, err)
		return "", "", false
	}
	if u == nil {
		markerError(w, http.StatusUnauthorized, "Sign in first.")
		return "", "", false
	}
	name := strings.ToLower(channel)
	if name == "" {
		name = strings.ToLower(u.Name)
	}
	if !channelname.Valid(name) {
		markerError(w, http.StatusBadRequest, "Enter a channel name.")
		return "", "", false
	}
	var owner string
	err = m.DB.QueryRow(r.Context(), "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", name).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		markerError(w, http.StatusNotFound, "Channel not found.")
		return "", "", false
	}
	if err != nil {
		markerFailed(w, err)
		return "", "", false
	}
	allowed, err := auth.CanModerate(r.Context(), m.DB, u.ID, owner)
	if err != nil {
		markerFailed(w, err)
		return "", "", false
	}
	if !allowed {
		markerError(w, http.StatusForbidden, "Only the streamer and channel moderators can mark this stream.")
		return "", "", false
	}
	return owner, name, true
}

// session returns this stream's markers, oldest first, and whether it is live.
func (m Markers) session(ctx context.Context, owner, broadcast string) ([]marker, time.Time, bool, error) {
	since, live, err := m.Since(ctx, broadcast)
	if err != nil || !live {
		return []marker{}, since, false, err
	}
	rows, err := m.DB.Query(ctx, `SELECT played_at,title FROM vod_chapters
 WHERE channel_id=$1 AND broadcast=$2 AND marker AND played_at >= $3 ORDER BY played_at,item_id`, owner, broadcast, since)
	if err != nil {
		return nil, since, false, err
	}
	found, err := pgx.CollectRows(rows, pgx.RowToStructByPos[marker])
	return found, since, true, err
}

func (m Markers) list(w http.ResponseWriter, r *http.Request) {
	owner, name, ok := m.authorize(w, r, r.URL.Query().Get("channel"))
	if !ok {
		return
	}
	markers, _, live, err := m.session(r.Context(), owner, name+".hang")
	if err != nil {
		markerFailed(w, err)
		return
	}
	_ = response.WriteJSON(w, http.StatusOK, map[string]any{"live": live, "markers": markers})
}

func (m Markers) add(w http.ResponseWriter, r *http.Request) {
	// The moment is when the button was pressed, not when the checks are done.
	at := time.Now()
	var body struct {
		Channel     string `json:"channel"`
		Description string `json:"description"`
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
	dec.DisallowUnknownFields()
	if dec.Decode(&body) != nil || dec.Decode(&struct{}{}) != io.EOF {
		markerError(w, http.StatusBadRequest, "Send a channel and a description, or neither.")
		return
	}
	owner, name, ok := m.authorize(w, r, body.Channel)
	if !ok {
		return
	}
	description := strings.TrimSpace(body.Description)
	if utf8.RuneCountInString(description) > maxMarkerDescription || strings.ContainsFunc(description, unicode.IsControl) {
		markerError(w, http.StatusBadRequest, "A description is one line of up to 140 characters.")
		return
	}
	if description == "" {
		description = "Marker"
	}
	broadcast := name + ".hang"
	markers, _, live, err := m.session(r.Context(), owner, broadcast)
	if err != nil {
		markerFailed(w, err)
		return
	}
	if !live {
		markerError(w, http.StatusConflict, "Markers can be added only while the stream is live.")
		return
	}
	if len(markers) >= maxMarkers {
		markerError(w, http.StatusTooManyRequests, "This stream has 100 markers, the most it can hold.")
		return
	}
	added := marker{Description: description}
	err = m.DB.QueryRow(r.Context(), `INSERT INTO vod_chapters(item_id,channel_id,broadcast,played_at,title,marker)
 VALUES(gen_random_uuid(),$1,$2,$3,$4,true) RETURNING played_at`, owner, broadcast, at, description).Scan(&added.At)
	if err != nil {
		markerFailed(w, err)
		return
	}
	_ = response.WriteJSON(w, http.StatusCreated, added)
}
