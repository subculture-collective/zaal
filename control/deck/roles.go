package deck

import (
	"context"
	"log"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// grant is one role one account holds in a channel.
type grant struct {
	// Name is the account that holds it; left out of the caller's own roles elsewhere.
	Name string `json:"name,omitempty"`
	// Role is "moderator", "vip" or "helper".
	Role string `json:"role"`
	// ChangedAt is when the role was last given or changed, or nil if that was before it was
	// recorded.
	ChangedAt *time.Time `json:"changed_at"`
	// Powers are a deck helper's; the other roles have none.
	Powers
}

// held is the roles the caller holds in one channel.
type held struct {
	Channel string  `json:"channel"`
	Roles   []grant `json:"roles"`
}

// roles answers GET /api/me/roles. "roles" is who holds a role in the caller's own channel, for
// the desk's roles table, and is empty for someone without a channel. "channels" is the other
// direction, the channels the caller helps run, for the desk's channel switcher. It only reads;
// each role is still given and taken where it was, through chat for moderators and VIPs and
// through the deck for helpers. A removed role is gone at the next read.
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
	grants := []grant{}
	if u.Role == auth.Streamer || u.Role == auth.Admin {
		rows, err := h.db.Query(r.Context(), `SELECT u.name, g.role, g.changed_at, g.triage, g.playing, g.curate FROM (
 SELECT user_id, 'moderator' AS role, changed_at, false AS triage, false AS playing, false AS curate FROM channel_moderators WHERE channel_id=$1
 UNION ALL SELECT user_id, 'vip', changed_at, false, false, false FROM channel_vips WHERE channel_id=$1
 UNION ALL SELECT user_id, 'helper', changed_at, can_triage, can_set_now_playing, can_curate FROM deck_helpers WHERE channel_id=$1
 ) g JOIN users u ON u.id=g.user_id ORDER BY lower(u.name), g.role`, u.ID)
		if err != nil {
			internal(err)
			return
		}
		grants, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (g grant, err error) {
			err = row.Scan(&g.Name, &g.Role, &g.ChangedAt, &g.Triage, &g.NowPlaying, &g.Curate)
			return g, err
		})
		if err != nil {
			internal(err)
			return
		}
	}
	channels, err := h.helps(r.Context(), u.ID)
	if err != nil {
		internal(err)
		return
	}
	_ = response.WriteJSON(w, 200, map[string]any{"roles": grants, "channels": channels})
}

// helps lists the channels where user holds a role, by channel name. A grant in the channel of
// someone who may no longer stream is left out, since there is no channel to run.
func (h *Handler) helps(ctx context.Context, user string) ([]held, error) {
	rows, err := h.db.Query(ctx, `SELECT c.name, g.role, g.changed_at, g.triage, g.playing, g.curate FROM (
 SELECT channel_id, 'moderator' AS role, changed_at, false AS triage, false AS playing, false AS curate FROM channel_moderators WHERE user_id=$1
 UNION ALL SELECT channel_id, 'vip', changed_at, false, false, false FROM channel_vips WHERE user_id=$1
 UNION ALL SELECT channel_id, 'helper', changed_at, can_triage, can_set_now_playing, can_curate FROM deck_helpers WHERE user_id=$1
 ) g JOIN users c ON c.id=g.channel_id AND c.role IN ('streamer','admin') ORDER BY lower(c.name), g.role`, user)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	channels := []held{}
	for rows.Next() {
		var channel string
		var g grant
		if err := rows.Scan(&channel, &g.Role, &g.ChangedAt, &g.Triage, &g.NowPlaying, &g.Curate); err != nil {
			return nil, err
		}
		if len(channels) == 0 || channels[len(channels)-1].Channel != channel {
			channels = append(channels, held{Channel: channel})
		}
		channels[len(channels)-1].Roles = append(channels[len(channels)-1].Roles, g)
	}
	return channels, rows.Err()
}
