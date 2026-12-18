package points

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/response"
)

func byName(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, channel, user string) (int64, error) {
	var value int64
	err := db.QueryRow(ctx, `SELECT coalesce(sum(l.amount),0)::bigint FROM users u
 LEFT JOIN point_ledger l ON l.channel_id=u.id AND l.user_id=$2
 WHERE lower(u.name)=$1 AND u.role IN ('streamer','admin') GROUP BY u.id`, strings.ToLower(channel), user).Scan(&value)
	return value, err
}

func balanceHandler(db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		u, err := user(r)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if u == nil {
			w.WriteHeader(401)
			return
		}
		amount, err := byName(r.Context(), db, r.PathValue("channel"), u.ID)
		if errors.Is(err, pgx.ErrNoRows) {
			w.WriteHeader(404)
			return
		}
		if err != nil {
			w.WriteHeader(500)
			return
		}
		_ = response.WriteJSON(w, 200, map[string]int64{"balance": amount})
	}
}

func Command(nc *nats.Conn) func(context.Context, pgx.Tx, intake.Command) error {
	return func(ctx context.Context, tx pgx.Tx, c intake.Command) error {
		amount, err := byName(ctx, tx, c.Channel, c.UserID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		return intake.Reply(ctx, nc, c, fmt.Sprintf("you have %d channel points.", amount))
	}
}
