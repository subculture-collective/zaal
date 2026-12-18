package deck

import (
	"errors"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/internal/response"
)

// Source reads only on-air fields for the owner authenticated by SourceHandler.
// Compute the successor in producer desk order before filtering to the active row.
func (h *Handler) Source(w http.ResponseWriter, r *http.Request, owner string) {
	w.Header().Set("Cache-Control", "no-store")
	var item struct {
		Title    *string `json:"title,omitempty"`
		Warning  *string `json:"trigger_warning,omitempty"`
		Next     *string `json:"up_next,omitempty"`
		Question *string `json:"question,omitempty"`
	}
	err := h.db.QueryRow(r.Context(), `WITH approved AS (
 SELECT coalesce(nullif(i.title_override,''),i.title,'') AS title,i.trigger_warning,i.on_screen_at,
 s.position AS segment_position,s.id AS segment_id,i.position,i.id
 FROM deck_items i LEFT JOIN deck_segments s ON s.channel_id=i.channel_id AND s.id=i.segment_id
 WHERE i.channel_id=$1 AND i.status='approved'
), ordered AS (
 SELECT title,trigger_warning,on_screen_at,
 CASE WHEN $2 THEN lead(title) OVER (ORDER BY segment_position,segment_id,position,id) END AS up_next
 FROM approved
)
SELECT o.title,nullif(o.trigger_warning,''),nullif(o.up_next,''),q.body
 FROM users u LEFT JOIN ordered o ON o.on_screen_at IS NOT NULL
 LEFT JOIN deck_questions q ON q.channel_id=u.id AND q.showing AND q.status='approved'
 WHERE u.id=$1 AND u.role IN ('streamer','admin')`, owner, r.URL.Query().Get("next") == "1").Scan(&item.Title, &item.Warning, &item.Next, &item.Question)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		_ = response.WriteJSON(w, 403, map[string]string{"error": "channel access ended"})
	case err != nil:
		log.Printf("deck source: %v", err)
		_ = response.WriteJSON(w, 500, map[string]string{"error": "could not read deck"})
	case item.Title == nil && item.Question == nil:
		_ = response.WriteJSON(w, 200, nil)
	default:
		_ = response.WriteJSON(w, 200, item)
	}
}
