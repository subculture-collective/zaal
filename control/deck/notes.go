package deck

import (
	"context"
	"crypto/cipher"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
	"github.com/subculture-collective/zaal/control/internal/watchurl"
	"github.com/subculture-collective/zaal/control/vod"
)

type showNotes struct {
	recordings *vod.Handler
	origin     string
	key        cipher.AEAD
	client     *http.Client
}

type note struct {
	ID           string `json:"id"`
	Title        string `json:"title"`
	URL          string `json:"url"`
	Summary      string `json:"summary"`
	RecordingURL string `json:"recording_url,omitempty"`
}

func (h *Handler) played(ctx context.Context, owner *auth.User) ([]note, error) {
	broadcast := auth.Broadcast(owner.Name)
	rows, err := h.db.Query(ctx, `SELECT i.id,
 coalesce(nullif(trim(i.title_override),''),nullif(trim(i.title),''),'Untitled link'),
 i.url,coalesce(i.enrichment->>'summary',''),coalesce(c.recording,'')
 FROM deck_items i LEFT JOIN vod_chapters c
 ON c.item_id=i.id AND c.channel_id=i.channel_id AND c.broadcast=$2
 WHERE i.channel_id=$1 AND i.status='played' ORDER BY i.played_at,i.id`, owner.ID, broadcast)
	if err != nil {
		return nil, err
	}
	ids := map[string]bool{}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (note, error) {
		var n note
		var id string
		err := row.Scan(&n.ID, &n.Title, &n.URL, &n.Summary, &id)
		// A link or extracted text may itself contain a Discord credential.
		if embeddedHook.MatchString(n.URL) {
			n.URL = ""
		}
		n.Title = embeddedHook.ReplaceAllString(n.Title, "[webhook removed]")
		n.Summary = embeddedHook.ReplaceAllString(n.Summary, "[webhook removed]")
		if id != "" {
			ids[id] = true
		}
		return n, err
	})
	if err != nil || len(ids) == 0 {
		return items, err
	}
	chapters, err := h.notes.recordings.Chapters(ctx, broadcast, slices.Collect(maps.Keys(ids)))
	if err != nil {
		return nil, err
	}
	links := make(map[string]string)
	for recording, list := range chapters {
		for _, c := range list {
			q := url.Values{"broadcast": {broadcast}, "recording": {recording}, "t": {strconv.FormatInt(c.OffsetMS/1000, 10)}}
			links[c.ItemID] = h.notes.origin + watchurl.Path(q)
		}
	}
	for i := range items {
		items[i].RecordingURL = links[items[i].ID]
	}
	return items, nil
}

var escapeText = strings.NewReplacer("\\", "\\\\", "[", "\\[", "]", "\\]", "*", "\\*", "_", "\\_", "`", "\\`", "~", "\\~", "<", "\\<", ">", "\\>", "|", "\\|")
var escapeLink = strings.NewReplacer("<", "%3C", ">", "%3E", "\\", "%5C", " ", "%20", "\n", "%0A", "\r", "%0D", "\t", "%09")

func (n note) markdown() string {
	plain := func(s string) string { return escapeText.Replace(strings.Join(strings.Fields(s), " ")) }
	line := "- " + plain(n.Title)
	if n.URL != "" {
		line += " [Source](<" + escapeLink.Replace(n.URL) + ">)"
	}
	if n.RecordingURL != "" {
		line += " [Recording](<" + escapeLink.Replace(n.RecordingURL) + ">)"
	}
	if n.Summary != "" {
		line += " — " + plain(n.Summary)
	}
	return line
}

func (h *Handler) serveNotes(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	internal := func() { fail(500, "Could not access show notes.") }
	u, err := h.user(r)
	if err != nil {
		internal()
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}
	channel := r.PathValue("channel")
	if (u.Role != auth.Streamer && u.Role != auth.Admin) || (channel != "" && !strings.EqualFold(channel, u.Name)) {
		fail(403, "Channel owner required.")
		return
	}
	if (r.Method == "PUT" || r.Method == "POST") && h.notes.key == nil {
		fail(503, "Discord export is disabled.")
		return
	}
	ctx := r.Context()
	switch r.Method {
	case "DELETE":
		_, err = h.db.Exec(ctx, "DELETE FROM deck_discord WHERE channel_id=$1", u.ID)
	case "PUT":
		var body struct {
			URL string `json:"url"`
		}
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		d.DisallowUnknownFields()
		if media != "application/json" || d.Decode(&body) != nil || d.Decode(new(any)) != io.EOF || !webhook.MatchString(body.URL) {
			fail(400, "Invalid Discord webhook.")
			return
		}
		sealed := h.notes.key.Seal(nil, nil, []byte(body.URL), discordAAD(u.ID))
		_, err = h.db.Exec(ctx, `INSERT INTO deck_discord(channel_id,sealed_url) VALUES($1,$2)
 ON CONFLICT(channel_id) DO UPDATE SET sealed_url=excluded.sealed_url`, u.ID, sealed)
	case "POST":
		if r.ContentLength != 0 {
			fail(400, "Send an empty request to export the saved list.")
			return
		}
		var sealed []byte
		err = h.db.QueryRow(ctx, "SELECT sealed_url FROM deck_discord WHERE channel_id=$1", u.ID).Scan(&sealed)
		if errors.Is(err, pgx.ErrNoRows) {
			fail(409, "Set a Discord webhook first.")
			return
		}
		if err != nil {
			internal()
			return
		}
		raw, err := h.notes.key.Open(nil, nil, sealed, discordAAD(u.ID))
		if err != nil || !webhook.Match(raw) {
			fail(409, "Replace the Discord webhook.")
			return
		}
		items, err := h.played(ctx, u)
		if err != nil {
			internal()
			return
		}
		if len(items) == 0 {
			fail(409, "No played items.")
			return
		}
		messages := discordMessages(items)
		if len(messages) == 0 {
			fail(422, "A link exceeds the Discord message limit.")
			return
		}
		if !h.notes.send(ctx, string(raw), messages) {
			fail(502, "Discord export stopped. Check the channel before retrying.")
			return
		}
	default:
		format := r.URL.Query().Get("format")
		if format != "" && format != "md" && format != "json" {
			fail(400, "Choose md or json.")
			return
		}
		items, err := h.played(ctx, u)
		if err != nil {
			internal()
			return
		}
		if format == "json" {
			_ = response.WriteJSON(w, 200, map[string]any{"items": items})
			return
		}
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		for _, n := range items {
			_, _ = io.WriteString(w, n.markdown()+"\n")
		}
		return
	}
	if err != nil {
		internal()
		return
	}
	w.WriteHeader(204)
}
