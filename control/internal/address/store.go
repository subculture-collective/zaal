package address

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

const lifetime = "24 hours"

// ObserveChat keeps only the latest verified issuance per authenticated account.
// Never surface driver errors (which can include row data) to logs or clients.
func (v Verifier) ObserveChat(r *http.Request, db *pgxpool.Pool, userID string) {
	tag := v.tag(r)
	if tag == nil {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 250*time.Millisecond)
	defer cancel()
	_, _ = db.Exec(ctx, `INSERT INTO address_observations (user_id, address_tag) VALUES ($1,$2)
        ON CONFLICT (user_id) DO UPDATE SET address_tag = excluded.address_tag, observed_at = excluded.observed_at
        WHERE address_observations.observed_at <= excluded.observed_at`, userID, tag)
}

// Matches compares a verified request with one account's unexpired observation.
// A missing observation, changed key or ambiguous path can never match.
func (v Verifier) Matches(r *http.Request, db *pgxpool.Pool, userID string) (bool, error) {
	tag := v.tag(r)
	if tag == nil {
		return false, nil
	}
	var match bool
	err := db.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM address_observations
        WHERE user_id = $1 AND address_tag = $2 AND observed_at > now() - $3::interval AND observed_at <= now())`, userID, tag, lifetime).Scan(&match)
	if err != nil {
		return false, errors.New("address match unavailable")
	}
	return match, nil
}

// Prune also runs when recording is disabled.
func Prune(ctx context.Context, db *pgxpool.Pool) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	_, err := db.Exec(ctx, `DELETE FROM address_observations WHERE observed_at <= now() - $1::interval`, lifetime)
	return err
}
