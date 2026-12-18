package cliproom

import (
	"errors"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// Source reads only the selection of the paired channel. The URL stays
// server-side as the cache key, even when the provider has no title.
func Source(db *pgxpool.Pool, cards *Cards) func(http.ResponseWriter, *http.Request, string) {
	return func(w http.ResponseWriter, r *http.Request, owner string) {
		w.Header().Set("Cache-Control", "no-store")
		var raw, submitter *string
		err := db.QueryRow(r.Context(), `SELECT i.url, fan.name FROM users u
 LEFT JOIN cliproom_items i ON i.channel_id=u.id AND i.playing AND i.approved
 LEFT JOIN users fan ON fan.id=i.submitter
 WHERE u.id=$1 AND u.role IN ('streamer','admin')`, owner).Scan(&raw, &submitter)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			_ = response.WriteJSON(w, 403, map[string]string{"error": "channel access ended"})
		case err != nil:
			log.Printf("clip room source: %v", err)
			_ = response.WriteJSON(w, 500, map[string]string{"error": "could not read clip room selection"})
		case raw == nil:
			_ = response.WriteJSON(w, 200, nil)
		default:
			_ = response.WriteJSON(w, 200, map[string]string{"title": cards.lookup(*raw).Title, "submitter": *submitter})
		}
	}
}
