package deck

import (
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// grant is one role one account holds in a channel.
type grant struct {
	Name string `json:"name"`
	// Role is "moderator", "vip" or "helper".
	Role string `json:"role"`
	// ChangedAt is when the role was last given or changed, or nil if that was before it was
	// recorded.
	ChangedAt *time.Time `json:"changed_at"`
	// Powers are a deck helper's; the other roles have none.
	Powers
}

// roles answers GET /api/me/roles: the caller's own channel's moderators, VIPs and deck helpers
// in one list, for the desk's roles table. It only reads; each role is still given and taken
// where it was, through chat for moderators and VIPs and through the deck for helpers.
func (h *Handler) roles(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	internal := func(err error) { log.Printf("deck: roles: %v", err); fail(500, "could not list roles") }
	u, err := h.user(r)
	if err != nil {
		internal(err)
		return
	}
	if u == nil {
		fail(401, "sign in first")
		return
	}
	if u.Role != auth.Streamer && u.Role != auth.Admin {
		fail(403, "channel owner required")
		return
	}
	rows, err := h.db.Query(r.Context(), `SELECT u.name, g.role, g.changed_at, g.triage, g.playing, g.curate FROM (
 SELECT user_id, 'moderator' AS role, changed_at, false AS triage, false AS playing, false AS curate FROM channel_moderators WHERE channel_id=$1
 UNION ALL SELECT user_id, 'vip', changed_at, false, false, false FROM channel_vips WHERE channel_id=$1
 UNION ALL SELECT user_id, 'helper', changed_at, can_triage, can_set_now_playing, can_curate FROM deck_helpers WHERE channel_id=$1
 ) g JOIN users u ON u.id=g.user_id ORDER BY lower(u.name), g.role`, u.ID)
	if err != nil {
		internal(err)
		return
	}
	grants, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (g grant, err error) {
		err = row.Scan(&g.Name, &g.Role, &g.ChangedAt, &g.Triage, &g.NowPlaying, &g.Curate)
		return g, err
	})
	if err != nil {
		internal(err)
		return
	}
	_ = response.WriteJSON(w, 200, map[string]any{"roles": grants})
}
