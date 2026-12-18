package deck

import (
	"context"
	"errors"
	"log"
	"net/url"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/deck/ai"
)

// Match a whole domain or subdomain, never a substring in a path or query.
// The initial list adapts Newsroom's screen (THIRD_PARTY_NOTICES.md).
func hostRisk(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "low"
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	for _, domain := range []string{
		"fox.com", "foxnews.com", "foxbusiness.com", "disney.com", "disneyplus.com", "abc.com", "abcnews.go.com",
		"wbd.com", "hbo.com", "max.com", "cnn.com", "paramount.com", "cbs.com", "cbsnews.com",
		"nbcuniversal.com", "nbc.com", "nbcnews.com", "peacocktv.com", "sonypictures.com", "crunchyroll.com",
		"nfl.com", "nba.com", "mlb.com", "nhl.com", "espn.com", "spotify.com", "music.apple.com", "music.youtube.com",
		"universalmusic.com", "sonymusic.com", "wmg.com", "netflix.com",
	} {
		if host == domain || strings.HasSuffix(host, "."+domain) {
			return "high"
		}
	}
	return "low"
}

// decide holds the same channel lock as grants and owner settings. Always
// save a local rating, even when there is no provider or extraction failed.
func queueAI(ctx context.Context, tx pgx.Tx, id string) error {
	var raw string
	if err := tx.QueryRow(ctx, "SELECT url FROM deck_items WHERE id=$1", id).Scan(&raw); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `UPDATE deck_items i SET enrichment=jsonb_build_object('dmca_risk',$2::text),
 ai_pending=EXISTS(SELECT FROM channel_ai a JOIN deck_settings s USING(channel_id)
 WHERE a.channel_id=i.channel_id AND a.enabled AND s.ai_enabled) WHERE id=$1`, id, hostRisk(raw))
	return err
}

// RunEnrichment waits for extraction when approval wins the race. Claim
// before sending so a restart or a second worker cannot bill the call twice.
func (h *Handler) RunEnrichment(ctx context.Context, provider ai.Provider) {
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		found, err := h.enrichNext(ctx, provider)
		if err != nil && ctx.Err() == nil {
			log.Printf("deck enrichment: %v", err)
		}
		if found && err == nil {
			timer.Reset(0)
		} else {
			timer.Reset(time.Second)
		}
	}
}

func (h *Handler) enrichNext(ctx context.Context, provider ai.Provider) (bool, error) {
	var id, owner, risk, month string
	var in ai.Input
	err := pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		// Take the same owner lock as grant changes and triage. Roll
		// back the claim when a different paid call is still in flight.
		err := tx.QueryRow(ctx, `UPDATE deck_items SET ai_pending=false WHERE id=(
 SELECT i.id FROM deck_items i JOIN users u ON u.id=i.channel_id
 WHERE i.ai_pending AND i.status='approved' AND i.kind<>'link'
 ORDER BY i.approved_at,i.id LIMIT 1 FOR NO KEY UPDATE OF u,i SKIP LOCKED)
 RETURNING id,channel_id,enrichment->>'dmca_risk',coalesce(left(extracted_text,$1),'')`, ai.MaxChars).Scan(&id, &owner, &risk, &in.Text)
		if err != nil || provider == nil || h.budget == nil || strings.TrimSpace(in.Text) == "" {
			return err
		}
		var eligible bool
		if err := tx.QueryRow(ctx, "SELECT role IN ('streamer','admin') FROM users WHERE id=$1", owner).Scan(&eligible); err != nil || !eligible {
			return err
		}
		month, err = h.reserve(ctx, tx, owner)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if month == "" {
		h.Publish.DeckChanged(owner)
		return true, nil
	}
	result, usage, callErr := provider.Enrich(ctx, in)
	if err := h.recordUsage(ctx, owner, month, usage); err != nil {
		return true, err
	}
	if callErr != nil {
		h.Publish.DeckChanged(owner)
		return true, nil
	}
	if risk == "high" {
		result.Risk = risk
	}
	tag, err := h.db.Exec(ctx, `UPDATE deck_items i SET enrichment=$2
 FROM channel_ai a JOIN deck_settings s USING(channel_id)
 WHERE i.id=$1 AND i.status='approved' AND i.channel_id=a.channel_id AND a.enabled AND s.ai_enabled`, id, result)
	if err == nil && tag.RowsAffected() == 1 {
		h.Publish.DeckChanged(owner)
	}
	return true, err
}
