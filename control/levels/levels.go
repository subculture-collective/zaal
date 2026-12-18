// Package levels derives channel badges from lifetime ledger credits.
package levels

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

var thresholds = []int64{0, 300, 1000, 5000, 10000}

type settings struct {
	Labels      []string `json:"labels"`
	Leaderboard bool     `json:"leaderboard"`
}

func (s settings) badge(earned int64) string {
	for i := len(thresholds) - 1; i > 0; i-- {
		if earned >= thresholds[i] {
			return s.Labels[i]
		}
	}
	return s.Labels[0]
}

type entry struct {
	Name   string `json:"name"`
	Earned int64  `json:"earned"`
	Badge  string `json:"badge"`
}

type handler struct {
	db     *pgxpool.Pool
	user   func(*http.Request) (*auth.User, error)
	notify func(string, string)
}

func Routes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error), notify func(string, string)) {
	h := handler{db, user, notify}
	const path = "/api/channels/{name}/levels"
	protect := http.NewCrossOriginProtection()
	for _, route := range []string{"GET " + path, "PUT " + path, "PUT " + path + "/privacy", "POST " + path + "/badges"} {
		mux.Handle(route, protect.Handler(http.HandlerFunc(h.serve)))
	}
}

func (h handler) serve(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int) {
		_ = response.WriteJSON(w, status, map[string]string{"error": http.StatusText(status)})
	}
	ctx := r.Context()
	var owner string
	var s settings
	name := r.PathValue("name")
	err := h.db.QueryRow(ctx, `SELECT u.id,coalesce(l.labels,ARRAY['Newcomer','Regular','Local','Veteran','Legend']), coalesce(l.leaderboard,false)
 FROM users u LEFT JOIN channel_levels l ON l.channel_id=u.id
 WHERE lower(u.name)=$1 AND u.role IN ('streamer','admin')`, name).Scan(&owner, &s.Labels, &s.Leaderboard)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(404)
		return
	}
	if err != nil {
		fail(500)
		return
	}
	decode := func(v any) bool {
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
		d.DisallowUnknownFields()
		return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
	}
	if r.Method == "POST" {
		var ids []uuid.UUID
		if !decode(&ids) || len(ids) == 0 || len(ids) > 200 {
			fail(400)
			return
		}
		badges, err := h.badges(ctx, owner, s, ids)
		if err != nil {
			fail(500)
			return
		}
		_ = response.WriteJSON(w, 200, badges)
		return
	}
	u, err := h.user(r)
	if err != nil {
		fail(500)
		return
	}
	if r.Method == "PUT" {
		if u == nil {
			fail(401)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/privacy") {
			var p struct {
				Hidden *bool `json:"hidden"`
			}
			if !decode(&p) || p.Hidden == nil {
				fail(400)
				return
			}
			query := "DELETE FROM hidden_levels WHERE channel_id=$1 AND user_id=$2"
			if *p.Hidden {
				query = "INSERT INTO hidden_levels(channel_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING"
			}
			_, err = h.db.Exec(ctx, query, owner, u.ID)
		} else {
			if u.ID != owner {
				fail(403)
				return
			}
			var next settings
			if !decode(&next) || len(next.Labels) != len(thresholds) {
				fail(400)
				return
			}
			for i, label := range next.Labels {
				label = strings.TrimSpace(label)
				if label == "" || utf8.RuneCountInString(label) > 20 || strings.ContainsFunc(label, unicode.IsControl) {
					fail(400)
					return
				}
				next.Labels[i] = label
			}
			_, err = h.db.Exec(ctx, `INSERT INTO channel_levels(channel_id,labels,leaderboard) VALUES($1,$2,$3)
 ON CONFLICT(channel_id) DO UPDATE SET labels=$2,leaderboard=$3`, owner, next.Labels, next.Leaderboard)
			if err == nil && h.notify != nil {
				h.notify(name, "levels")
			}
		}
		if err != nil {
			fail(500)
			return
		}
		w.WriteHeader(204)
		return
	}
	result := struct {
		settings
		Thresholds []int64 `json:"thresholds"`
		Owner      bool    `json:"owner"`
		Hidden     *bool   `json:"hidden"`
		Top        []entry `json:"top"`
	}{settings: s, Thresholds: thresholds, Top: []entry{}}
	if u != nil {
		result.Owner = u.ID == owner
		err = h.db.QueryRow(ctx, "SELECT EXISTS(SELECT FROM hidden_levels WHERE channel_id=$1 AND user_id=$2)", owner, u.ID).Scan(&result.Hidden)
		if err != nil {
			fail(500)
			return
		}
	}
	if s.Leaderboard {
		result.Top, err = h.top(ctx, owner, s)
		if err != nil {
			fail(500)
			return
		}
	}
	_ = response.WriteJSON(w, 200, result)
}

// Chat needs only a label for each mounted sender, never their point total.
func (h handler) badges(ctx context.Context, owner string, s settings, ids []uuid.UUID) (map[string]string, error) {
	rows, err := h.db.Query(ctx, `SELECT user_id,sum(amount)::bigint FROM point_ledger
 WHERE channel_id=$1 AND user_id=ANY($2::uuid[]) AND amount>0 GROUP BY user_id`, owner, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for _, id := range ids {
		out[id.String()] = s.badge(0)
	}
	for rows.Next() {
		var id string
		var earned int64
		if err := rows.Scan(&id, &earned); err != nil {
			return nil, err
		}
		out[id] = s.badge(earned)
	}
	return out, rows.Err()
}

func (h handler) top(ctx context.Context, owner string, s settings) ([]entry, error) {
	rows, err := h.db.Query(ctx, `SELECT u.name,sum(p.amount)::bigint AS earned
 FROM point_ledger p JOIN users u ON p.user_id=u.id
 JOIN channel_levels l ON l.channel_id=p.channel_id AND l.leaderboard
 WHERE p.channel_id=$1 AND p.amount>0 AND NOT EXISTS
 (SELECT FROM hidden_levels h WHERE h.channel_id=p.channel_id AND h.user_id=p.user_id)
 GROUP BY u.id ORDER BY earned DESC,u.id LIMIT 20`, owner)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (entry, error) {
		var e entry
		err := row.Scan(&e.Name, &e.Earned)
		e.Badge = s.badge(e.Earned)
		return e, err
	})
}
