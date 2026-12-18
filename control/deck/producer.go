package deck

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// Keep the projection narrow even if the enrichment job stores more fields.
type producerEnrichment struct {
	Summary     string   `json:"summary,omitempty"`
	Credibility string   `json:"credibility,omitempty"`
	Topics      []string `json:"topics,omitempty"`
	DMCA        string   `json:"dmca_risk,omitempty"`
	Warning     bool     `json:"content_warning,omitempty"`
}

type approvedItem struct {
	ID         string              `json:"id"`
	URL        string              `json:"url"`
	Title      string              `json:"title"`
	Segment    string              `json:"segment"`
	Notes      string              `json:"notes"`
	Warning    string              `json:"trigger_warning"`
	Playing    bool                `json:"playing"`
	CanSearch  bool                `json:"can_search,omitempty"`
	Enrichment *producerEnrichment `json:"enrichment,omitempty"`
}

type deckAction struct {
	Action string `json:"action"`
	Target string `json:"target"`
}

func (h *Handler) producer(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	internal := func() { fail(500, "Could not access the deck.") }
	ctx := r.Context()
	u, err := h.user(r)
	if err != nil {
		internal()
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}
	var owner string
	err = h.db.QueryRow(ctx, `SELECT id FROM users WHERE lower(name)=lower($1) AND role IN ('streamer','admin')`, r.PathValue("channel")).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(404, "Channel unavailable.")
		return
	}
	if err != nil {
		internal()
		return
	}
	full := owner == u.ID || u.Role == auth.Admin
	p := Powers{Curate: true, NowPlaying: true}
	// Writes check the specific permission under the channel lock below.
	if !full && r.Method != "PUT" {
		p, err = HelperPowers(ctx, h.db, owner, u.ID)
		if err != nil {
			internal()
			return
		}
		if !p.Curate && !p.NowPlaying {
			fail(403, "Deck access required.")
			return
		}
	}
	switch r.Method {
	case "HEAD":
		w.WriteHeader(204)
	case "POST":
		if id := r.PathValue("id"); id != "" {
			h.related(w, r, owner, id)
			return
		}
		h.deckToken(w, owner)
	case "GET":
		rows, err := h.db.Query(ctx, `SELECT i.id,i.url,coalesce(nullif(i.title_override,''),i.title,''),coalesce(s.name,''),
 coalesce(i.moderator_notes,''),coalesce(i.trigger_warning,''),i.on_screen_at IS NOT NULL,$2 AND (`+searchable+`),i.enrichment
 FROM deck_items i LEFT JOIN deck_segments s ON s.channel_id=i.channel_id AND s.id=i.segment_id
 WHERE i.channel_id=$1 AND i.status='approved' ORDER BY s.position,s.id,i.position,i.id`, owner, h.Search != nil)
		if err != nil {
			internal()
			return
		}
		items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[approvedItem])
		if err != nil {
			internal()
			return
		}
		usage, err := h.spend(ctx, h.db, owner)
		if err != nil {
			internal()
			return
		}
		if !usage.enabled {
			usage.Pause = ""
		}
		var questions []question
		if p.NowPlaying {
			questions, err = h.questions(ctx, owner, false)
			if err != nil {
				internal()
				return
			}
		}
		_ = response.WriteJSON(w, 200, map[string]any{"items": items, "can_curate": p.Curate, "can_set_now_playing": p.NowPlaying, "ai_pause": usage.Pause, "questions": questions})
	case "PUT":
		id := r.PathValue("id")
		var a deckAction
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
		dec.DisallowUnknownFields()
		if media != "application/json" || uuid.Validate(id) != nil || dec.Decode(&a) != nil || dec.Decode(new(any)) != io.EOF || !a.valid(id) {
			fail(400, "Invalid deck action.")
			return
		}
		changed := false
		err = pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
			// Triage holds this same lock while appending approved rows.
			if _, err := tx.Exec(ctx, "SELECT FROM users WHERE id=$1 FOR NO KEY UPDATE", owner); err != nil {
				return err
			}
			if !full {
				var allowed bool
				err := tx.QueryRow(ctx, `SELECT CASE WHEN $3 THEN can_curate ELSE can_set_now_playing END
 FROM deck_helpers WHERE channel_id=$1 AND user_id=$2 FOR SHARE`, owner, u.ID, a.Target != "").Scan(&allowed)
				if errors.Is(err, pgx.ErrNoRows) || (err == nil && !allowed) {
					return errDeckAccess
				}
				if err != nil {
					return err
				}
			}
			if a.Action == "post" {
				return h.postVideo(ctx, tx, owner, id, rand.Text())
			}
			var err error
			changed, err = a.apply(ctx, tx, owner, id)
			return err
		})
		if errors.Is(err, intake.ErrVideoCooldown) {
			fail(429, "Wait 15 seconds between now-playing posts.")
			return
		}
		if errors.Is(err, errDeckAccess) {
			fail(403, "Deck permission required.")
			return
		}
		if errors.Is(err, pgx.ErrNoRows) {
			fail(409, "The deck changed. Check the current list.")
			return
		}
		if err != nil {
			internal()
			return
		}
		if changed {
			if a.Action == "play" && h.Publish != nil {
				h.Publish(owner, "deck.now_playing", "")
			}
			h.Publish.DeckChanged(owner)
		}
		w.WriteHeader(204)
	}
}

var errDeckAccess = errors.New("deck permission required")

func (a deckAction) valid(id string) bool {
	switch a.Action {
	case "play", "finish", "post":
		return a.Target == ""
	case "before", "after":
		source, err := uuid.Parse(id)
		target, targetErr := uuid.Parse(a.Target)
		return err == nil && targetErr == nil && source != target
	}
	return false
}

func (a deckAction) apply(ctx context.Context, tx pgx.Tx, owner, id string) (bool, error) {
	if a.Target != "" {
		// Insert next to the anchor in its segment. Re-rank only approved
		// items and write only positions or memberships that actually changed.
		var changed bool
		err := tx.QueryRow(ctx, `WITH anchor AS (
 SELECT position,segment_id FROM deck_items WHERE channel_id=$1 AND id=$3 AND status='approved'
 AND EXISTS(SELECT FROM deck_items WHERE channel_id=$1 AND id=$2 AND status='approved')
), ranked AS (
 SELECT i.id,CASE WHEN i.id=$2 THEN a.segment_id ELSE i.segment_id END AS segment_id,
 row_number() OVER (ORDER BY CASE WHEN i.id=$2 THEN a.position ELSE i.position END,
 CASE WHEN i.id=$2 THEN $4::int ELSE 0 END,i.id)-1 AS position
 FROM deck_items i CROSS JOIN anchor a WHERE i.channel_id=$1 AND i.status='approved'
), moved AS (
 UPDATE deck_items i SET position=r.position,segment_id=r.segment_id FROM ranked r
 WHERE i.id=r.id AND (i.position,i.segment_id) IS DISTINCT FROM (r.position,r.segment_id)
 RETURNING 1
)
SELECT EXISTS(SELECT FROM moved) FROM anchor`, owner, id, a.Target, map[string]int{"before": -1, "after": 1}[a.Action]).Scan(&changed)
		return changed, err
	}
	var playing bool
	if err := tx.QueryRow(ctx, "SELECT on_screen_at IS NOT NULL FROM deck_items WHERE channel_id=$1 AND id=$2 AND status='approved'", owner, id).Scan(&playing); err != nil {
		return false, err
	}
	if a.Action == "finish" && !playing {
		return false, pgx.ErrNoRows
	}
	if a.Action == "play" && playing {
		return false, nil
	}
	if _, err := tx.Exec(ctx, `UPDATE deck_items SET status='played',played_at=clock_timestamp()
 WHERE channel_id=$1 AND status='approved' AND on_screen_at IS NOT NULL`, owner); err != nil {
		return false, err
	}
	if a.Action == "finish" {
		return true, nil
	}
	// Commit the mark with the play. The recorder may still be writing
	// this frame, so VOD resolves its position outside the channel lock.
	_, err := tx.Exec(ctx, `WITH opened AS (
 UPDATE deck_items SET on_screen_at=clock_timestamp()
 WHERE channel_id=$1 AND id=$2 AND status='approved'
 RETURNING id,channel_id,on_screen_at,title_override,title
)
INSERT INTO vod_chapters(item_id,channel_id,broadcast,played_at,title)
SELECT i.id,i.channel_id,lower(u.name)||'.hang',i.on_screen_at,
 coalesce(nullif(trim(i.title_override),''),nullif(trim(i.title),''),'Untitled link')
FROM opened i JOIN users u ON u.id=i.channel_id JOIN deck_settings s ON s.channel_id=i.channel_id
WHERE s.chapter_on_open ON CONFLICT (item_id) DO NOTHING`, owner, id)
	return true, err
}
