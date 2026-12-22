package vod

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/qoe"
)

type summary struct {
	Peak     *int     `json:"peak"`
	Average  *float64 `json:"average"`
	Follows  *int     `json:"follows"`
	Messages *int     `json:"messages"`
	Clips    int      `json:"clips"`
	QoE      string   `json:"qoe"`
}

// Summary derives the window from a finished recording, never from caller-supplied dates.
func (h *Handler) Summary(user func(*http.Request) (*auth.User, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "private, no-store")
		u, err := user(r)
		if err != nil {
			http.Error(w, "session unavailable", 503)
			return
		}
		if u == nil {
			http.Error(w, "sign in", 401)
			return
		}
		b, id, err := pathParts(r)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		if u.Role != auth.Admin && (u.Role != auth.Streamer || auth.Broadcast(u.Name) != b) {
			http.Error(w, "forbidden", 403)
			return
		}
		if h.store == nil || h.stats == nil {
			http.Error(w, "summary unavailable", 503)
			return
		}
		ctx := r.Context()
		if mark, err := h.mark(ctx, b, id); err != nil || mark.deleted {
			if err == nil {
				err = errNoRecording
			}
			h.fail(w, r, err)
			return
		}
		index, err := h.finishedIndex(ctx, b, id, sourceRendition)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		db := h.stats.db
		var s summary
		if err := db.QueryRow(ctx, "SELECT count(*) FROM clips WHERE broadcast=$1 AND recording=$2 AND deleted_at IS NULL AND gone_at IS NULL", b, id).Scan(&s.Clips); err != nil {
			h.fail(w, r, err)
			return
		}
		if start := index.Segments[0].Capture; start != nil {
			end := start.Add(playable(index.Segments))
			if err := db.QueryRow(ctx, `SELECT count(*) FROM follows f JOIN users u ON u.id=f.channel_id
 WHERE lower(u.name)||'.hang'=$1 AND f.created_at >= $2 AND f.created_at < $3`, b, *start, end).Scan(&s.Follows); err != nil {
				h.fail(w, r, err)
				return
			}
			// Latency events represent five seconds of playback. Include silent buckets
			// in the denominator, but leave both figures unknown without any samples.
			var hasEvents bool
			err := db.QueryRow(ctx, `SELECT count(*) > 0, nullif(max(n),0),nullif(sum(n),0)::float8/ceil(extract(epoch from ($3::timestamptz-$2::timestamptz))/5)
 FROM (SELECT count(DISTINCT session) FILTER (WHERE type='latency') n FROM qoe_events
 WHERE broadcast=$1 AND received_at >= $2 AND received_at < $3
 GROUP BY date_bin('5 seconds',CASE WHEN sent_at >= $2 AND sent_at < $3 THEN sent_at ELSE received_at END,$2)) samples`, b, *start, end).Scan(&hasEvents, &s.Peak, &s.Average)
			if err == nil && hasEvents {
				var report strings.Builder
				if qoe.WriteReport(ctx, db, &report, qoe.ReportOptions{Broadcast: b, From: *start, To: end}) == nil {
					s.QoE = report.String()
				}
			}
			if h.ReplayCount != nil {
				timeout, cancel := context.WithTimeout(ctx, 3*time.Second)
				defer cancel()
				if n, err := h.ReplayCount(timeout, b, *start, end); err == nil {
					s.Messages = &n
				}
			}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(s)
	}
}
