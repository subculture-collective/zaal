package points

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

type offer struct {
	Question string   `json:"question"`
	Outcomes []string `json:"outcomes"`
	Limit    int32    `json:"limit"`
	Seconds  int      `json:"seconds"`
}

type prediction struct {
	offer
	ID    string  `json:"id"`
	Pools []int64 `json:"pools"`
}

func (v *offer) valid() bool {
	v.Question = strings.TrimSpace(v.Question)
	if v.Question == "" || utf8.RuneCountInString(v.Question) > 120 || v.Limit <= 0 || v.Seconds < 30 || v.Seconds > 1800 || len(v.Outcomes) < 2 || len(v.Outcomes) > 10 {
		return false
	}
	seen := map[string]bool{}
	for i, label := range v.Outcomes {
		label = strings.TrimSpace(label)
		key := strings.ToLower(label)
		if label == "" || utf8.RuneCountInString(label) > 60 || seen[key] {
			return false
		}
		v.Outcomes[i] = label
		seen[key] = true
	}
	return true
}

// PredictCommand processes an admitted /predict seconds limit question | A | B.
// Invalid requests are terminal. Only infrastructure failures need redelivery.
func PredictCommand(ctx context.Context, tx pgx.Tx, c intake.Command) error {
	args := strings.SplitN(c.Text, " ", 4)
	if len(args) != 4 || !strings.EqualFold(args[0], "/predict") || uuid.Validate(c.UserID) != nil {
		return nil
	}
	seconds, err := strconv.Atoi(args[1])
	if err != nil {
		return nil
	}
	limit, err := strconv.ParseInt(args[2], 10, 32)
	if err != nil {
		return nil
	}
	fields := strings.Split(args[3], "|")
	var owner string
	err = tx.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')", c.Channel).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	err = openPrediction(ctx, tx, owner, c.UserID, offer{fields[0], fields[1:], int32(limit), seconds})
	var problem apiError
	if errors.As(err, &problem) {
		return nil
	}
	return err
}

func openPrediction(ctx context.Context, tx pgx.Tx, owner, actor string, v offer) error {
	if !v.valid() {
		return apiError{400, "Enter a question, 2–10 different outcomes, a positive limit and 30–1800 seconds."}
	}
	allowed, err := auth.CanModerate(ctx, tx, actor, owner)
	if err != nil {
		return err
	}
	if !allowed {
		return apiError{403, "Moderator required."}
	}
	tag, err := tx.Exec(ctx, `INSERT INTO point_predictions(channel_id,question,outcomes,stake_limit,closes_at)
 VALUES($1,$2,$3,$4,clock_timestamp()+make_interval(secs=>$5)) ON CONFLICT DO NOTHING`, owner, v.Question, v.Outcomes, v.Limit, v.Seconds)
	if err == nil && tag.RowsAffected() == 0 {
		return apiError{409, "Settle the current prediction first."}
	}
	return err
}

func currentPrediction(r *http.Request, db *pgxpool.Pool) (*prediction, error) {
	var v prediction
	err := db.QueryRow(r.Context(), `SELECT p.id,p.question,p.outcomes,p.stake_limit,
 greatest(0,ceil(extract(epoch from p.closes_at-clock_timestamp())))::integer,
 ARRAY(SELECT coalesce(sum(s.amount),0) FROM generate_subscripts(p.outcomes,1) i
 LEFT JOIN point_stakes s ON s.prediction_id=p.id AND s.outcome=i GROUP BY i ORDER BY i)
 FROM point_predictions p JOIN users u ON u.id=p.channel_id
 WHERE lower(u.name)=lower($1) AND u.role IN ('streamer','admin') AND p.result IS NULL`, r.PathValue("channel")).Scan(&v.ID, &v.Question, &v.Outcomes, &v.Limit, &v.Seconds, &v.Pools)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &v, err
}

// Both settlement and admission lock this row before inspecting the time or
// reading stakes. Use the wall clock after any lock wait, not transaction start.
func changePrediction(ctx context.Context, db *pgxpool.Pool, id, actor, action string, outcome, amount int32) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		var channel, key string
		var count, limit int32
		if err := tx.QueryRow(ctx, `SELECT id,channel_id,cardinality(outcomes),stake_limit FROM point_predictions
 WHERE id=$1 AND result IS NULL FOR UPDATE`, id).Scan(&key, &channel, &count, &limit); err != nil {
			return err
		}
		mod, err := auth.CanModerate(ctx, tx, actor, channel)
		if err != nil {
			return err
		}
		if action == "cancel" {
			outcome = 0
		} else if outcome < 1 || outcome > count {
			return apiError{400, "Choose an outcome."}
		}
		if action == "stake" {
			if mod {
				return apiError{403, "Owners and moderators cannot stake points here."}
			}
			if amount < 1 || amount > limit {
				return apiError{400, "Stake outside the limit."}
			}
			var adult bool
			if err := tx.QueryRow(ctx, `SELECT birth_date IS NOT NULL AND birth_date <=
 (clock_timestamp() AT TIME ZONE 'UTC')::date-interval '18 years' FROM users WHERE id=$1`, actor).Scan(&adult); err != nil {
				return err
			}
			if !adult {
				return apiError{403, "A stored birth date showing age 18 or older is required."}
			}
			tag, err := tx.Exec(ctx, `INSERT INTO point_stakes(prediction_id,user_id,outcome,amount)
 SELECT id,$2,$3,$4 FROM point_predictions WHERE id=$1 AND closes_at>clock_timestamp() ON CONFLICT DO NOTHING`, id, actor, outcome, amount)
			if err != nil {
				return err
			}
			if tag.RowsAffected() != 1 {
				return apiError{409, "Betting closed or stake already recorded."}
			}
			return Apply(ctx, tx, channel, actor, "prediction:"+key+":stake", "prediction_stake", -int64(amount))
		}
		if !mod {
			return apiError{403, "Moderator required."}
		}
		if action != "cancel" && action != "resolve" {
			return pgx.ErrNoRows
		}
		tag, err := tx.Exec(ctx, `UPDATE point_predictions SET result=$2 WHERE id=$1 AND ($2=0 OR closes_at<=clock_timestamp())`, id, outcome)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return apiError{409, "Betting is still open."}
		}
		// Numeric integer division avoids floating-point rounding and intermediate
		// bigint overflow. Every entry is committed with the terminal result.
		reason := "payout"
		if outcome == 0 {
			reason = "refund"
		}
		tag, err = tx.Exec(ctx, `INSERT INTO point_ledger(channel_id,user_id,entry_key,reason,amount)
 SELECT $1,user_id,$2,$3,CASE WHEN $4::integer=0 THEN amount ELSE
 div(amount::numeric*(SELECT sum(amount) FROM point_stakes WHERE prediction_id=$5),sum(amount) OVER ())::bigint END
 FROM point_stakes WHERE prediction_id=$5 AND ($4=0 OR outcome=$4)`, channel, "prediction:"+key+":"+reason, "prediction_"+reason, outcome, id)
		if err == nil && outcome != 0 && tag.RowsAffected() == 0 {
			return apiError{409, "No winning stakes. Cancel to refund the pool."}
		}
		return err
	})
}

// PredictionRoutes exposes the public pool and authenticated prediction actions.
func PredictionRoutes(mux *http.ServeMux, db *pgxpool.Pool, session func(*http.Request) (*auth.User, error)) {
	const path = "/api/channels/{channel}/prediction"
	route(mux, "GET "+path, session, func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		return currentPrediction(r, db)
	})
	route(mux, "POST "+path, session, func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		var v offer
		if !decode(w, r, &v) {
			return nil, apiError{400, "Check the prediction."}
		}
		owner, err := channelID(r, db)
		if err != nil {
			return nil, err
		}
		return nil, pgx.BeginFunc(r.Context(), db, func(tx pgx.Tx) error { return openPrediction(r.Context(), tx, owner, u.ID, v) })
	})
	route(mux, "POST /api/predictions/{id}/{action}", session, func(w http.ResponseWriter, r *http.Request, u *auth.User) (any, error) {
		var v struct {
			Outcome int32
			Amount  int32
		}
		if r.PathValue("action") != "cancel" && !decode(w, r, &v) {
			return nil, apiError{400, "Check the outcome and stake."}
		}
		return nil, changePrediction(r.Context(), db, r.PathValue("id"), u.ID, r.PathValue("action"), v.Outcome, v.Amount)
	})
}
