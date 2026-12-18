package deck

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/response"
	"github.com/subculture-collective/zaal/control/preview"
)

// CommandSettings is internal. Chatd asks for links and questions and
// sends no message content to this endpoint.
func CommandSettings(db *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var command string
		err := db.QueryRow(r.Context(), `SELECT d.command FROM deck_settings d JOIN users u ON u.id=d.channel_id
 WHERE lower(u.name)=$1 AND u.role IN ('streamer','admin') AND d.enabled`, r.PathValue("channel")).Scan(&command)
		if errors.Is(err, pgx.ErrNoRows) {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if err != nil {
			w.WriteHeader(500)
			return
		}
		_ = response.WriteJSON(w, 200, command)
	}
}

var linkPattern = regexp.MustCompile(`(?i)https?://[^\s\p{Z}]+`)

func normalized(u *url.URL) string {
	n := *u
	n.Host = strings.ToLower(n.Host)
	if n.Scheme == "https" && n.Port() == "443" || n.Scheme == "http" && n.Port() == "80" {
		n.Host = strings.TrimSuffix(n.Host, ":"+n.Port())
	}
	if n.Path == "" {
		n.Path = "/"
	}
	q := n.Query()
	for key := range q {
		k := strings.ToLower(key)
		if strings.HasPrefix(k, "utm_") || k == "fbclid" || k == "gclid" {
			q.Del(key)
		}
	}
	n.RawQuery = q.Encode()
	n.ForceQuery = false
	return n.String()
}

// Submit runs with the command receipt in one transaction. The settings row
// lock serializes concurrent link matches and changes to the submission rules.
func (h *Handler) Submit(ctx context.Context, tx pgx.Tx, c intake.Command) error {
	var owner, command string
	var duplicates bool
	err := tx.QueryRow(ctx, `SELECT d.channel_id,d.command,d.allow_duplicates
 FROM deck_settings d JOIN users u ON u.id=d.channel_id
 WHERE lower(u.name)=$1 AND u.role IN ('streamer','admin') AND d.enabled
 AND EXISTS (SELECT FROM users WHERE id=$2)
 AND (NOT d.followers_only OR EXISTS (SELECT FROM follows WHERE channel_id=d.channel_id AND follower_id=$2))
 FOR UPDATE OF d`, c.Channel, c.UserID).Scan(&owner, &command, &duplicates)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if text := intake.QuestionText(c.Text); text != "" {
		return h.submitQuestion(ctx, tx, owner, c, text)
	}
	if !intake.MatchesPrefix(c.Text, command) {
		return nil
	}
	changed := false
	seen := map[string]bool{}
	for _, raw := range linkPattern.FindAllString(c.Text, 5) {
		raw = strings.TrimRight(raw, ".,;:!?)]")
		u, err := preview.ParseURL(raw)
		if err != nil {
			continue
		}
		key := normalized(u)
		if seen[key] {
			continue
		}
		seen[key] = true
		var id string
		if !duplicates {
			err = tx.QueryRow(ctx, `SELECT id FROM deck_items WHERE channel_id=$1
 AND normalized_url=$2 AND status IN ('pending','approved')
 ORDER BY submitted_at,id LIMIT 1 FOR UPDATE`, owner, key).Scan(&id)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		if id == "" {
			err = tx.QueryRow(ctx, `INSERT INTO deck_items(channel_id,url,normalized_url,kind,submitter_id,submitter_name,raw_message)
 VALUES($1,$2,$3,'link',$4,$5,$6) RETURNING id`, owner, raw, key, c.UserID, c.User, c.Text).Scan(&id)
			if err != nil {
				return err
			}
		}
		result, err := tx.Exec(ctx, `INSERT INTO deck_submitters(item_id,user_id,raw_message)
 VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, id, c.UserID, c.Text)
		if err != nil {
			return err
		}
		changed = changed || result.RowsAffected() != 0
	}
	if changed && c.AfterCommit != nil {
		c.AfterCommit(func() { h.Publish.DeckChanged(owner) })
	}
	return nil
}

func Prune(ctx context.Context, db *pgxpool.Pool) error {
	if _, err := db.Exec(ctx, `DELETE FROM deck_availability WHERE expires_at <= now()`); err != nil {
		return err
	}
	_, err := db.Exec(ctx, `DELETE FROM deck_reports WHERE expires_at <= now();
 DELETE FROM deck_items WHERE status='rejected' AND rejected_at <= now()-interval '7 days'`)
	return err
}
