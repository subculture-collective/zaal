// Package ipban enforces temporary exact-address restrictions independently
// of account moderation and optional chat observations.
package ipban

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/netip"
	"os"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/internal/address"
)

type Policy struct {
	front address.Verifier
	key   []byte
}

func Enabled() (bool, error) {
	switch os.Getenv("IP_BANS") {
	case "", "false":
		return false, nil
	case "true":
		return true, nil
	default:
		return false, errors.New("invalid IP_BANS")
	}
}

func FromEnv(front address.Verifier) (*Policy, error) {
	if on, err := Enabled(); !on || err != nil {
		return nil, err
	}
	key, err := hex.DecodeString(os.Getenv("IP_BAN_KEY"))
	proxy, _ := hex.DecodeString(os.Getenv("ADDRESS_PROXY_TOKEN"))
	match, _ := hex.DecodeString(os.Getenv("ADDRESS_MATCH_KEY"))
	if err != nil || len(key) != 32 || hmac.Equal(key, proxy) || hmac.Equal(key, match) || len(proxy) != 32 {
		return nil, errors.New("IP bans need address verification and a separate IP_BAN_KEY")
	}
	return &Policy{front, key}, nil
}

func (p *Policy) mac(domain string, data []byte) []byte {
	h := hmac.New(sha256.New, p.key)
	h.Write([]byte(domain))
	h.Write(data)
	return h.Sum(nil)
}

func (p *Policy) tag(ip netip.Addr) []byte {
	if !ip.IsValid() {
		return nil
	}
	return p.mac("exact:", ip.AsSlice())
}

func allowed(ctx context.Context, db *pgxpool.Pool, tag []byte) int {
	if tag == nil {
		return http.StatusServiceUnavailable
	}
	var blocked bool
	if err := db.QueryRow(ctx, `SELECT EXISTS(SELECT FROM ip_bans WHERE tag=$1 AND created_at IS NOT NULL AND expires_at>statement_timestamp())`, tag).Scan(&blocked); err != nil {
		return http.StatusServiceUnavailable
	}
	if blocked {
		return http.StatusForbidden
	}
	return http.StatusNoContent
}

func (p *Policy) Check(r *http.Request, db *pgxpool.Pool) int {
	return allowed(r.Context(), db, p.tag(p.front.Verified(r)))
}

type Ban struct {
	ID      string    `json:"id"`
	Reason  string    `json:"reason"`
	Minutes int       `json:"minutes"`
	Expires time.Time `json:"expires_at,omitzero"`
}

var ErrInvalid = errors.New("invalid ban request")

// Preview never returns address material. Only its author can consume it once.
func (p *Policy) Preview(r *http.Request, db *pgxpool.Pool, actor, raw, reason string, minutes int) (Ban, error) {
	ip := p.front.Exact(raw)
	self := p.front.Verified(r)
	if !ip.IsValid() || !self.IsValid() || self == ip || minutes < 5 || minutes > 1440 {
		return Ban{}, ErrInvalid
	}
	switch reason {
	case "Repeated spam", "Repeated harassment", "Repeated ban evasion":
	default:
		return Ban{}, ErrInvalid
	}
	b := Ban{Reason: reason, Minutes: minutes}
	err := db.QueryRow(r.Context(), `INSERT INTO ip_bans(actor,reason,minutes,tag) VALUES($1,$2,$3,$4) RETURNING id`, actor, reason, minutes, p.tag(ip)).Scan(&b.ID)
	return b, err
}

func (p *Policy) Confirm(r *http.Request, db *pgxpool.Pool, actor, id string) (Ban, error) {
	self := p.tag(p.front.Verified(r))
	if self == nil {
		return Ban{}, ErrInvalid
	}
	ctx := r.Context()
	var b Ban
	// Serialise rare confirmations, including across instances. Avoid unique
	// violations whose PostgreSQL error detail would contain the private tag.
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "LOCK TABLE ip_bans IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, expire); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `UPDATE ip_bans AS pending
 SET created_at=statement_timestamp(), expires_at=statement_timestamp()+minutes*interval '1 minute'
 WHERE id=$1 AND actor=$2 AND tag<>$3 AND created_at IS NULL
 AND previewed_at>statement_timestamp()-interval '2 minutes'
 AND NOT EXISTS (SELECT FROM ip_bans WHERE tag=pending.tag AND created_at IS NOT NULL)
 RETURNING id,reason,minutes,expires_at`, id, actor, self).Scan(&b.ID, &b.Reason, &b.Minutes, &b.Expires)
	})
	return b, err
}

func Active(ctx context.Context, db *pgxpool.Pool) ([]Ban, error) {
	rows, err := db.Query(ctx, `SELECT id,reason,minutes,expires_at FROM ip_bans WHERE tag IS NOT NULL AND created_at IS NOT NULL AND expires_at>statement_timestamp() ORDER BY expires_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	bans := []Ban{}
	for rows.Next() {
		var b Ban
		if err := rows.Scan(&b.ID, &b.Reason, &b.Minutes, &b.Expires); err != nil {
			return nil, err
		}
		bans = append(bans, b)
	}
	return bans, rows.Err()
}

func Revoke(ctx context.Context, db *pgxpool.Pool, id, actor string) error {
	result, err := db.Exec(ctx, `UPDATE ip_bans SET tag=NULL,revoked_at=statement_timestamp(),revoked_by=$2
 WHERE id=$1 AND tag IS NOT NULL AND expires_at>statement_timestamp()`, id, actor)
	if err != nil || result.RowsAffected() != 1 {
		return errors.New("could not lift active ban")
	}
	return nil
}

const expire = `UPDATE ip_bans SET tag=NULL,expired_at=expires_at
 WHERE tag IS NOT NULL AND expires_at<=statement_timestamp()`

// Prune records the actual expiry, even following downtime. Enforcement
// always uses database time directly, independent of this sweep.
func Prune(ctx context.Context, db *pgxpool.Pool) error {
	_, err := db.Exec(ctx, expire+`;
 DELETE FROM ip_bans WHERE (created_at IS NULL AND previewed_at<=now()-interval '2 minutes')
 OR coalesce(revoked_at,expired_at)<now()-interval '30 days'`)
	return err
}
