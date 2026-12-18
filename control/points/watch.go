package points

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/directory"
)

// WatchRoute accepts playback samples only for a signed-in viewer of a live channel.
func WatchRoute(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error), live Live, allowed func(context.Context, string, string) (bool, error)) {
	mux.Handle("POST /api/points/watch/{broadcast}", http.NewCrossOriginProtection().Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u, err := user(r)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if u == nil {
			w.WriteHeader(401)
			return
		}
		ms, err := strconv.Atoi(r.URL.Query().Get("played_ms"))
		if err != nil || ms < 0 || ms > 60000 {
			w.WriteHeader(400)
			return
		}
		ctx := r.Context()
		channels, err := live(ctx)
		if err != nil {
			w.WriteHeader(503)
			return
		}
		for _, c := range channels {
			if c.Broadcast != r.PathValue("broadcast") {
				continue
			}
			ok, err := allowed(ctx, c.Broadcast, u.ID)
			if err != nil {
				w.WriteHeader(503)
				return
			}
			if ok {
				if err := watch(ctx, db, c, u.ID, ms, time.Now()); err != nil {
					w.WriteHeader(500)
					return
				}
			}
			break
		}
		w.WriteHeader(204)
	})))
}

func watch(ctx context.Context, db *pgxpool.Pool, c directory.Channel, user string, ms int, now time.Time) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var owner string
		if err := tx.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=lower($1)", c.Name).Scan(&owner); err != nil {
			return err
		}
		// Serialize all tabs on one row. Only the overlap between observed server
		// time and the player's reported active interval can count.
		if _, err := tx.Exec(ctx, `INSERT INTO point_watch(channel_id,user_id,started_at,last_seen)
 VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, owner, user, c.StartedAt, now); err != nil {
			return err
		}
		var total int
		err := tx.QueryRow(ctx, `UPDATE point_watch SET watched_ms=CASE
 WHEN started_at<>$3 THEN 0
 WHEN $4::timestamptz-last_seen>interval '1 minute' THEN watched_ms
 ELSE watched_ms+least($5::integer,greatest(0,floor(extract(epoch from ($4-last_seen))*1000)::integer)) END,
 last_seen=greatest(last_seen,$4), started_at=$3
 WHERE channel_id=$1 AND user_id=$2 RETURNING watched_ms`, owner, user, c.StartedAt, now, ms).Scan(&total)
		const period = 300000
		if err != nil || total < period {
			return err
		}
		if _, err = tx.Exec(ctx, "UPDATE point_watch SET watched_ms=watched_ms-$3 WHERE channel_id=$1 AND user_id=$2", owner, user, period); err != nil {
			return err
		}
		settings, err := readSettings(ctx, tx, owner)
		if err != nil {
			return err
		}
		var earned int64
		if err = tx.QueryRow(ctx, `SELECT coalesce(sum(amount),0) FROM point_ledger
 WHERE channel_id=$1 AND user_id=$2 AND reason='watch' AND created_at>now()-interval '1 hour'`, owner, user).Scan(&earned); err != nil {
			return err
		}
		amount := min(int64(settings.Watch), int64(settings.Cap)-earned)
		if amount <= 0 {
			return nil
		}
		return Apply(ctx, tx, owner, user, "watch:"+uuid.NewString(), "watch", amount)
	})
}
