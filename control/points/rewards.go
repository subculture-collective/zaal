package points

import (
	"context"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/events"
)

type reward struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Cost      int32  `json:"cost"`
	Cooldown  int32  `json:"cooldown"`
	Stock     int32  `json:"stock"`
	AllowText bool   `json:"allow_text"`
	Alert     bool   `json:"alert"`
}

type redemption struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Viewer string `json:"viewer"`
	Note   string `json:"note"`
	Cost   int32  `json:"cost"`
}

// RewardRoutes serves the public catalogue and the owner's private desk queue.
func RewardRoutes(mux *http.ServeMux, db *pgxpool.Pool, session func(*http.Request) (*auth.User, error), publish events.Publish) {
	owner := func(pattern string, fn endpoint) {
		route(mux, pattern, session, func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
			if u == nil || (u.Role != auth.Streamer && u.Role != auth.Admin) {
				return nil, apiError{403, "Channel owner required."}
			}
			return fn(w, r, u)
		})
	}
	route(mux, "GET /api/channels/{channel}/rewards", session, func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		id, err := channelID(r, db)
		if err != nil {
			return nil, err
		}
		rows, err := db.Query(r.Context(), `SELECT id,title,cost,cooldown,stock,allow_text,alert FROM point_rewards
 WHERE channel_id=$1 AND active ORDER BY title,id`, id)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, pgx.RowToStructByPos[reward])
	})
	owner("POST /api/me/rewards", func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		var v reward
		if !decode(w, r, &v) || v.Cost <= 0 || v.Cooldown < 0 || v.Stock < 0 {
			return nil, apiError{400, "Check cost, stock and cooldown."}
		}
		v.Title = strings.TrimSpace(v.Title)
		if v.Title == "" || utf8.RuneCountInString(v.Title) > 80 {
			return nil, apiError{400, "Enter a title up to 80 characters."}
		}
		err := db.QueryRow(r.Context(), `INSERT INTO point_rewards(channel_id,title,cost,cooldown,stock,allow_text,alert)
 VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`, u.ID, v.Title, v.Cost, v.Cooldown, v.Stock, v.AllowText, v.Alert).Scan(&v.ID)
		return v, err
	})
	owner("DELETE /api/me/rewards/{id}", func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		_, err := db.Exec(r.Context(), "UPDATE point_rewards SET active=false WHERE id=$1 AND channel_id=$2", r.PathValue("id"), u.ID)
		return nil, err
	})
	route(mux, "POST /api/rewards/{id}/redeem", session, func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		var input struct {
			Request string `json:"request"`
			Note    string `json:"note"`
		}
		if !decode(w, r, &input) || uuid.Validate(input.Request) != nil || utf8.RuneCountInString(input.Note) > 300 {
			return nil, apiError{400, "Check the request and viewer text."}
		}
		return nil, redeem(r.Context(), db, u, r.PathValue("id"), input.Request, strings.TrimSpace(input.Note), publish)
	})
	owner("GET /api/me/redemptions", func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		rows, err := db.Query(r.Context(), `SELECT d.id,r.title,v.name,d.note,d.cost FROM point_redemptions d
 JOIN point_rewards r ON r.id=d.reward_id JOIN users v ON v.id=d.user_id
 WHERE r.channel_id=$1 AND d.status='queued' ORDER BY d.created_at`, u.ID)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, pgx.RowToStructByPos[redemption])
	})
	owner("POST /api/me/redemptions/{id}/{action}", func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		return nil, finishReward(r.Context(), db, u.ID, r.PathValue("id"), r.PathValue("action"))
	})
}

func redeem(ctx context.Context, db *pgxpool.Pool, u *auth.User, id, request, note string, publish events.Publish) error {
	var channel, title string
	var alert bool
	var cost int32
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var cooldown, stock int32
		var allowText bool
		// Lock before counting. The next statement sees any concurrent order that
		// just committed, even if both callers arrived when one item remained.
		if err := tx.QueryRow(ctx, `SELECT channel_id,title,cost,cooldown,stock,allow_text,alert FROM point_rewards
 WHERE id=$1 AND active FOR UPDATE`, id).Scan(&channel, &title, &cost, &cooldown, &stock, &allowText, &alert); err != nil {
			return err
		}
		if note != "" && !allowText {
			return apiError{400, "This reward does not accept text."}
		}
		var duplicate, full, cooling bool
		err := tx.QueryRow(ctx, `SELECT coalesce(bool_or(user_id=$2 AND request_id=$3),false),
 $4::integer>0 AND count(*) FILTER(WHERE status<>'refunded') >= $4,
 coalesce(max(created_at)+make_interval(secs=>$5)>clock_timestamp(),false)
 FROM point_redemptions WHERE reward_id=$1`, id, u.ID, request, stock, cooldown).Scan(&duplicate, &full, &cooling)
		if err != nil {
			return err
		}
		if duplicate {
			alert = false
			return nil
		}
		if full {
			return apiError{409, "Sold out."}
		}
		if cooling {
			return apiError{409, "Reward on cooldown."}
		}
		var order string
		if err := tx.QueryRow(ctx, `INSERT INTO point_redemptions(reward_id,user_id,request_id,cost,note)
 VALUES($1,$2,$3,$4,$5) RETURNING id`, id, u.ID, request, cost, note).Scan(&order); err != nil {
			return err
		}
		return Apply(ctx, tx, channel, u.ID, "redeem:"+order, "redeem", -int64(cost))
	})
	if err == nil && alert && publish != nil {
		publish.Amount(channel, "redemption", u.Name+" redeemed "+title, int(cost))
	}
	return err
}

func finishReward(ctx context.Context, db *pgxpool.Pool, owner, id, action string) error {
	status := map[string]string{"fulfil": "fulfilled", "refund": "refunded"}[action]
	if status == "" {
		return pgx.ErrNoRows
	}
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var user, order string
		var cost int64
		err := tx.QueryRow(ctx, `UPDATE point_redemptions d SET status=$3 FROM point_rewards r
 WHERE d.id=$1 AND d.reward_id=r.id AND r.channel_id=$2 AND d.status='queued'
 RETURNING d.user_id,d.cost,d.id`, id, owner, status).Scan(&user, &cost, &order)
		if err != nil || action != "refund" {
			return err
		}
		return Apply(ctx, tx, owner, user, "refund:"+order, "refund", cost)
	})
}
