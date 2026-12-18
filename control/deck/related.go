package deck

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/internal/response"
)

const searchable = `i.status='approved' AND i.kind='article' AND coalesce(trim(i.title),'')<>''
 AND EXISTS(SELECT FROM channel_ai a JOIN deck_settings d USING(channel_id)
 JOIN users u ON u.id=a.channel_id WHERE a.channel_id=i.channel_id AND a.enabled AND d.ai_enabled
 AND u.role IN ('streamer','admin'))`

// The producer route has already checked deck access. Never accept a query
// from the client or use a moderator's title override.
func (h *Handler) related(w http.ResponseWriter, r *http.Request, owner, id string) {
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	unavailable := func() { fail(404, "Related reports are unavailable for this item.") }
	internal := func() { fail(500, "Could not check related reports.") }
	if h.Search == nil || uuid.Validate(id) != nil {
		unavailable()
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
	defer cancel()
	var hits []Hit
	var title, source string
	cacheMiss := func() bool {
		err := h.db.QueryRow(ctx, `SELECT left(i.title,240),i.url,c.hits FROM deck_items i
 LEFT JOIN deck_reports c ON c.item_id=i.id AND c.expires_at>now()
 WHERE i.channel_id=$1 AND i.id=$2 AND `+searchable, owner, id).Scan(&title, &source, &hits)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			unavailable()
		case err != nil:
			internal()
		case hits != nil:
			_ = response.WriteJSON(w, 200, hits)
		default:
			return true
		}
		return false
	}
	if !cacheMiss() {
		return
	}

	// Reserve across processes without keeping a transaction open during
	// search. A crashed process loses its reservation after the request deadline.
	var lease time.Time
	err := h.db.QueryRow(ctx, `UPDATE deck_search_gate SET available_at=clock_timestamp()+interval '10 seconds'
 WHERE available_at<=clock_timestamp() RETURNING available_at`).Scan(&lease)
	if errors.Is(err, pgx.ErrNoRows) {
		w.Header().Set("Retry-After", "1")
		fail(429, "Another search just ran. Try again in a moment.")
		return
	}
	if err != nil {
		internal()
		return
	}
	defer func() {
		release, stop := context.WithTimeout(context.WithoutCancel(ctx), time.Second)
		defer stop()
		_, _ = h.db.Exec(release, `UPDATE deck_search_gate SET available_at=clock_timestamp()+interval '1 second' WHERE available_at=$1`, lease)
	}()

	// Recheck both switches and any result committed before we got the slot.
	if !cacheMiss() {
		return
	}
	// Strip SearXNG engine selectors and other special syntax.
	words := strings.FieldsFunc(title, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsNumber(r) })
	if len(words) == 0 {
		unavailable()
		return
	}
	results, err := h.Search.Search(ctx, strings.Join(words, " "))
	if err != nil {
		fail(502, "Could not search for related reports. Try again later.")
		return
	}
	hits = otherReports(source, results)
	tag, err := h.db.Exec(ctx, `INSERT INTO deck_reports (item_id,hits,expires_at)
 SELECT i.id,$3,now()+interval '24 hours' FROM deck_items i
 WHERE i.channel_id=$1 AND i.id=$2 AND `+searchable+`
 ON CONFLICT(item_id) DO UPDATE SET hits=excluded.hits,expires_at=excluded.expires_at`, owner, id, hits)
	if err != nil {
		internal()
		return
	}
	if tag.RowsAffected() == 0 {
		unavailable()
		return
	}
	_ = response.WriteJSON(w, 200, hits)
}
