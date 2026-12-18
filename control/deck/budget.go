package deck

import (
	"context"
	"encoding/json/v2"
	"math"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/deck/ai"
)

// Integer microdollars per thousand tokens. Both prices must be explicit.
type price struct {
	Input  *int32 `json:"input"`
	Output *int32 `json:"output"`
}

type aiBudget struct {
	input, output int64
	limit         int64
}

func (b aiBudget) paid() bool { return b.input != 0 || b.output != 0 }

// ConfigureBudget runs once at startup, alongside ai.FromEnv. Never infer
// that an unknown model is free or that an absent cap means unlimited.
func (h *Handler) ConfigureBudget() bool {
	h.budget = nil
	var prices map[string]price
	if json.Unmarshal([]byte(os.Getenv("AI_PRICES")), &prices, json.RejectUnknownMembers(true)) != nil {
		return false
	}
	for model, p := range prices {
		if strings.TrimSpace(model) == "" || p.Input == nil || p.Output == nil || *p.Input < 0 || *p.Output < 0 {
			return false
		}
	}
	p, ok := prices[ai.ModelFromEnv()]
	if !ok {
		return false
	}
	b := aiBudget{input: int64(*p.Input), output: int64(*p.Output)}
	key := "AI_MONTHLY_CALLS"
	if b.paid() {
		key = "AI_MONTHLY_BUDGET"
	}
	limit, err := strconv.ParseUint(os.Getenv(key), 10, 53)
	if err != nil {
		return false
	}
	b.limit = int64(limit)
	h.budget = &b
	return true
}

type spend struct {
	Month         string `json:"month"`
	Budget        int64  `json:"monthly_budget"`
	CallLimit     int64  `json:"monthly_calls"`
	Calls         int64  `json:"calls"`
	Input         int64  `json:"input_tokens"`
	Output        int64  `json:"output_tokens"`
	Cost          int64  `json:"cost_micros"`
	TotalCalls    int64  `json:"total_calls"`
	TotalCost     int64  `json:"total_cost_micros"`
	Mode          string `json:"mode"`
	Limit         int64  `json:"platform_limit"`
	Pause         string `json:"pause"`
	enabled, busy bool
}

type queryer interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

const utcMonth = "date_trunc('month', now() AT TIME ZONE 'UTC')::date"

func (h *Handler) spend(ctx context.Context, db queryer, owner string) (spend, error) {
	var s spend
	var stalled bool
	err := db.QueryRow(ctx, `SELECT to_char(m.month,'YYYY-MM'),coalesce(a.enabled AND d.ai_enabled,false),
 coalesce(a.monthly_budget,0),coalesce(a.monthly_calls,0),coalesce(u.calls,0),
 coalesce(u.input_tokens,0),coalesce(u.output_tokens,0),coalesce(u.cost_micros,0),
 coalesce(p.calls,0),coalesce(p.cost_micros,0),p.pending_since IS NOT NULL,
 coalesce(p.pending_since < now()-interval '30 seconds',false)
 FROM (SELECT `+utcMonth+` AS month) m
 LEFT JOIN channel_ai a ON a.channel_id=$1
 LEFT JOIN deck_settings d ON d.channel_id=$1
 LEFT JOIN ai_usage u ON u.channel_id=$1 AND u.month=m.month
 LEFT JOIN ai_platform_usage p ON p.month=m.month`, owner).Scan(&s.Month, &s.enabled, &s.Budget, &s.CallLimit, &s.Calls, &s.Input, &s.Output, &s.Cost, &s.TotalCalls, &s.TotalCost, &s.busy, &stalled)
	if err != nil {
		return s, err
	}
	b := h.budget
	switch {
	case b == nil:
		s.Pause = "AI pricing or provider configuration is unavailable."
	case b.paid():
		s.Mode, s.Limit = "cost", b.limit
		switch {
		case stalled:
			s.Pause = "The platform is missing usage data for a paid call."
		case s.TotalCost >= b.limit:
			s.Pause = "The platform reached its monthly AI budget."
		case s.Cost >= s.Budget:
			s.Pause = "This channel reached its monthly AI budget."
		}
	default:
		s.Mode, s.Limit = "calls", b.limit
		switch {
		case s.TotalCalls >= b.limit:
			s.Pause = "The platform reached its monthly AI call limit."
		case s.Calls >= s.CallLimit:
			s.Pause = "This channel reached its monthly AI call limit."
		}
	}
	return s, nil
}

// Lock the platform month before reading either total. A paid call reserves
// the next turn until its actual cost is known. No DB lock spans provider I/O.
func (h *Handler) reserve(ctx context.Context, tx pgx.Tx, owner string) (string, error) {
	_, err := tx.Exec(ctx, `INSERT INTO ai_platform_usage(month) VALUES(`+utcMonth+`) ON CONFLICT DO NOTHING`)
	if err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, `SELECT FROM ai_platform_usage WHERE month=`+utcMonth+` FOR UPDATE`); err != nil {
		return "", err
	}
	s, err := h.spend(ctx, tx, owner)
	if err != nil || !s.enabled || s.Pause != "" {
		return "", err
	}
	if h.budget.paid() && s.busy {
		return "", pgx.ErrNoRows
	}
	if _, err = tx.Exec(ctx, `UPDATE ai_platform_usage SET calls=calls+1,
 pending_since=CASE WHEN $1 THEN now() ELSE pending_since END WHERE month=`+utcMonth, h.budget.paid()); err != nil {
		return "", err
	}
	_, err = tx.Exec(ctx, `INSERT INTO ai_usage(channel_id,month,calls) VALUES($1,`+utcMonth+`,1)
 ON CONFLICT(channel_id,month) DO UPDATE SET calls=ai_usage.calls+1`, owner)
	return s.Month + "-01", err
}

func (h *Handler) recordUsage(ctx context.Context, owner, month string, usage ai.Usage) error {
	// Settle the original month even after cancellation, revocation or midnight.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	in, out := int64(usage.InputTokens), int64(usage.OutputTokens)
	if in < 0 || out < 0 || in > math.MaxInt32 || out > math.MaxInt32 {
		in, out = 0, 0
	}
	b := h.budget
	// The sum of two signed 32-bit products plus rounding fits in int64.
	cost := (in*b.input + out*b.output + 999) / 1000
	return pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		if b.paid() {
			// Missing paid usage is not a free call. Keep the reservation
			// until reconciliation, including after a crash.
			_, err := tx.Exec(ctx, `UPDATE ai_platform_usage SET cost_micros=cost_micros+$2,
 pending_since=CASE WHEN $3 THEN NULL ELSE '-infinity'::timestamptz END WHERE month=$1::text::date`, month, cost, in > 0 && !usage.Incomplete)
			if err != nil {
				return err
			}
		}
		_, err := tx.Exec(ctx, `UPDATE ai_usage SET input_tokens=input_tokens+$3,output_tokens=output_tokens+$4,
 cost_micros=cost_micros+$5 WHERE channel_id=$1 AND month=$2::text::date`, owner, month, in, out, cost)
		return err
	})
}
