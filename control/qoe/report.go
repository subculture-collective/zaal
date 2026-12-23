package qoe

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ReportOptions chooses the events a report reads.
type ReportOptions struct {
	// From and To bound the receive time.
	From, To time.Time
	// Broadcast is one broadcast's name, or empty for all of them.
	Broadcast string
	// Every adds a table over time with a row per tier for each interval this
	// long; 0 leaves it out.
	Every time.Duration
}

// The events in the window, for one broadcast or all of them ($3 = ”).
const reportEvents = `events AS (
  SELECT * FROM qoe_events
  WHERE received_at >= $1 AND received_at < $2 AND ($3 = '' OR broadcast = $3)
)`

// Per broadcast: the tier each viewer ended on, and why viewers fell back.
const reportTiers = `WITH ` + reportEvents + `,
last AS (
  SELECT DISTINCT ON (session) session, broadcast, tier FROM events
  ORDER BY session, sent_at DESC, id DESC
),
shares AS (
  SELECT broadcast, count(*) AS viewers,
    count(*) FILTER (WHERE tier = 'live') AS on_moq,
    count(*) FILTER (WHERE tier = 'fallback') AS on_hls,
    count(*) FILTER (WHERE tier = 'stage') AS on_stage
  FROM last GROUP BY broadcast
),
reasons AS (
  SELECT broadcast,
    count(DISTINCT session) FILTER (WHERE reason = 'unsupported') AS unsupported,
    count(DISTINCT session) FILTER (WHERE reason = 'timeout') AS timeout,
    count(DISTINCT session) FILTER (WHERE reason = 'error') AS error,
    count(DISTINCT session) FILTER (WHERE reason = 'stalls') AS stalls,
    count(DISTINCT session) FILTER (WHERE reason = 'full') AS relays_full
  FROM events WHERE type = 'tier' AND tier = 'fallback' GROUP BY broadcast
)
SELECT broadcast, viewers, on_moq, on_hls, on_stage, on_moq::float8 / viewers,
  coalesce(unsupported, 0), coalesce(timeout, 0), coalesce(error, 0), coalesce(stalls, 0),
  coalesce(relays_full, 0)
FROM shares LEFT JOIN reasons USING (broadcast)
ORDER BY viewers DESC, broadcast`

// Per broadcast and tier: startup, latency, rebuffering and fatal errors. A
// latency reading stands for 5 s of playing, the players' reporting interval.
const reportQuality = `WITH ` + reportEvents + `
SELECT broadcast, tier, count(DISTINCT session),
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE type = 'startup') / 1000,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) FILTER (WHERE type = 'startup') / 1000,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE type = 'latency') / 1000,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) FILTER (WHERE type = 'latency') / 1000,
  percentile_cont(0.99) WITHIN GROUP (ORDER BY ms) FILTER (WHERE type = 'latency') / 1000,
  count(*) FILTER (WHERE type = 'rebuffer'),
  coalesce(sum(ms) FILTER (WHERE type = 'rebuffer'), 0)::float8
    / nullif(coalesce(sum(ms) FILTER (WHERE type = 'rebuffer'), 0)
      + 5000 * count(*) FILTER (WHERE type = 'latency'), 0),
  count(*) FILTER (WHERE type = 'error' AND fatal),
  count(*) FILTER (WHERE type = 'rebuffer') * 3600000.0::float8
    / nullif(coalesce(sum(ms) FILTER (WHERE type = 'rebuffer'), 0)
      + 5000 * count(*) FILTER (WHERE type = 'latency'), 0)
FROM events GROUP BY broadcast, tier
ORDER BY broadcast, tier DESC`

// Per interval of $4 and tier: viewers who played, latency, startup and
// rebuffering.
const reportOverTime = `WITH ` + reportEvents + `
SELECT date_bin($4::interval, received_at, $1) AS start, tier,
  count(DISTINCT session) FILTER (WHERE type = 'latency'),
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE type = 'latency') / 1000,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY ms) FILTER (WHERE type = 'latency') / 1000,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) FILTER (WHERE type = 'startup') / 1000,
  coalesce(sum(ms) FILTER (WHERE type = 'rebuffer'), 0)::float8
    / nullif(coalesce(sum(ms) FILTER (WHERE type = 'rebuffer'), 0)
      + 5000 * count(*) FILTER (WHERE type = 'latency'), 0)
FROM events GROUP BY start, tier
ORDER BY start, tier DESC`

// Per viewer: the transport they ended on, what kept them off a better one and
// how long their first picture took. The front row has no transport of its own,
// so it is 'stage'; 'unknown' is a player that left before one settled, or an
// older one that does not report it.
const reportEnded = `WITH ` + reportEvents + `,
tiers AS (
  SELECT DISTINCT ON (session) session, broadcast, tier FROM events
  ORDER BY session, sent_at DESC, id DESC
),
transports AS (
  SELECT DISTINCT ON (session) session, transport FROM events WHERE transport IS NOT NULL
  ORDER BY session, sent_at DESC, id DESC
),
causes AS (
  SELECT DISTINCT ON (session) session, transport, cause FROM events WHERE type = 'transport'
  ORDER BY session, sent_at DESC, id DESC
),
startups AS (
  SELECT session, min(ms) AS ms FROM events WHERE type = 'startup' GROUP BY session
),
ended AS (
  SELECT broadcast, CASE WHEN tier = 'stage' THEN tier ELSE coalesce(t.transport, 'unknown') END AS transport,
    CASE WHEN tier <> 'stage' AND c.transport = t.transport THEN c.cause END AS cause, startups.ms
  FROM tiers LEFT JOIN transports t USING (session) LEFT JOIN causes c USING (session)
    LEFT JOIN startups USING (session)
)`

// Counts of viewers by the transport they ended on, from a table with a
// transport column.
const countTransports = `count(*) AS viewers,
  count(*) FILTER (WHERE transport = 'webtransport'),
  count(*) FILTER (WHERE transport = 'websocket'),
  count(*) FILTER (WHERE transport = 'll-hls'),
  count(*) FILTER (WHERE transport = 'stage'),
  count(*) FILTER (WHERE transport = 'unknown')`

const reportTransports = reportEnded + `
SELECT broadcast, ` + countTransports + `
FROM ended GROUP BY broadcast ORDER BY viewers DESC, broadcast`

// Over every broadcast in the report: why viewers were not on a better transport.
const reportCauses = reportEnded + `
SELECT transport, coalesce(cause, ''), count(*), count(*)::float8 / sum(count(*)) OVER (),
  percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) / 1000
FROM ended GROUP BY transport, cause
ORDER BY array_position(ARRAY['webtransport', 'websocket', 'll-hls', 'stage', 'unknown'], transport),
  count(*) DESC, cause`

// The relays players left, over every broadcast in the report.
const reportRelays = `WITH ` + reportEvents + `
SELECT relay_from, coalesce(relay, ''), cause, count(*), count(DISTINCT session)
FROM events WHERE type = 'relay' GROUP BY relay_from, relay, cause
ORDER BY count(*) DESC, relay_from, relay, cause`

// Per interval of $4: viewers by the transport they were on at its end, or when
// they left.
const reportTransportsOverTime = `WITH ` + reportEvents + `,
binned AS (SELECT *, date_bin($4::interval, received_at, $1) AS start FROM events),
tiers AS (
  SELECT DISTINCT ON (start, session) start, session, tier FROM binned
  ORDER BY start, session, sent_at DESC, id DESC
),
transports AS (
  SELECT DISTINCT ON (start, session) start, session, transport FROM binned WHERE transport IS NOT NULL
  ORDER BY start, session, sent_at DESC, id DESC
),
ended AS (
  SELECT start, CASE WHEN tier = 'stage' THEN tier ELSE coalesce(transport, 'unknown') END AS transport
  FROM tiers LEFT JOIN transports USING (start, session)
)
SELECT start, ` + countTransports + `
FROM ended GROUP BY start ORDER BY start`

// The transports as the report shows them.
var transportNames = map[string]string{
	"webtransport": "WebTransport", "websocket": "WebSocket", "ll-hls": "LL-HLS", "stage": "Stage",
}

// The tiers as viewers know them.
var tierNames = map[string]string{"live": "MoQ", "fallback": "LL-HLS", "stage": "Stage"}

func tierName(tier string) string {
	if name, ok := tierNames[tier]; ok {
		return name
	}
	return tier
}

// WriteReport writes a plain-text report of what players measured in the
// window: the tier each viewer ended on and why they fell back, the transport
// they ended on and what kept them off a better one, the relays they left if any,
// then startup, latency and rebuffering per broadcast and tier, and with Every the same over time. It reads the stored events only, so it covers QOE_RETENTION at most.
func WriteReport(ctx context.Context, pool *pgxpool.Pool, w io.Writer, o ReportOptions) error {
	which := "every broadcast"
	if o.Broadcast != "" {
		which = o.Broadcast
	}
	fmt.Fprintf(w, "Player QoE from %s to %s UTC, %s.\n",
		o.From.UTC().Format("2006-01-02 15:04"), o.To.UTC().Format("2006-01-02 15:04"), which)
	args := []any{o.From, o.To, o.Broadcast}

	tiers, err := tierShares(ctx, pool, args)
	if err != nil {
		return err
	}
	if len(tiers) == 0 {
		_, err := fmt.Fprintln(w, "No player sent anything in this window.")
		return err
	}
	tw := tabwriter.NewWriter(w, 0, 0, 2, ' ', 0)
	fmt.Fprint(tw, "\nViewers by the tier they ended on, and why they fell back to LL-HLS\n")
	fmt.Fprint(tw, "broadcast\tviewers\tMoQ\tLL-HLS\tStage\tMoQ share\tunsupported\ttimeout\terror\tstalls\trelays full\n")
	for _, t := range tiers {
		fmt.Fprintf(tw, "%s\t%d\t%d\t%d\t%d\t%s\t%d\t%d\t%d\t%d\t%d\n", t.broadcast, t.viewers,
			t.moq, t.hls, t.stage, percent(&t.share), t.unsupported, t.timeout, t.errored, t.stalls, t.full)
	}

	if err := writeTransports(ctx, pool, tw, args); err != nil {
		return err
	}

	if err := writeRelays(ctx, pool, tw, args); err != nil {
		return err
	}

	quality, err := tierQuality(ctx, pool, args)
	if err != nil {
		return err
	}
	fmt.Fprint(tw, "\nStartup, latency and rebuffering, in seconds\n")
	fmt.Fprint(tw, "broadcast\ttier\tviewers\tstartup p50\tp95\tlatency p50\tp95\tp99\trebuffers\trebuffer ratio\tfatal errors\tstalls/viewer-hour\n")
	for _, q := range quality {
		fmt.Fprintf(tw, "%s\t%s\t%d\t%s\t%s\t%s\t%s\t%s\t%d\t%s\t%d\t%s\n",
			q.broadcast, tierName(q.tier), q.viewers, inSeconds(q.startup50), inSeconds(q.startup95),
			inSeconds(q.latency50), inSeconds(q.latency95), inSeconds(q.latency99), q.rebuffers,
			percent(q.ratio), q.fatal, inSeconds(q.stallsPerHour))
	}

	if o.Every > 0 {
		rows, err := pool.Query(ctx, reportOverTime, append(args, o.Every.String())...)
		if err != nil {
			return err
		}
		fmt.Fprintf(tw, "\nEvery %s, in seconds\n", shortDuration(o.Every))
		fmt.Fprint(tw, "from (UTC)\ttier\tviewers\tlatency p50\tp95\tstartup p50\trebuffer ratio\n")
		err = forEach(rows, func(row pgx.Rows) error {
			var start time.Time
			var tier string
			var viewers int64
			var latency50, latency95, startup50, ratio *float64
			if err := row.Scan(&start, &tier, &viewers, &latency50, &latency95, &startup50, &ratio); err != nil {
				return err
			}
			fmt.Fprintf(tw, "%s\t%s\t%d\t%s\t%s\t%s\t%s\n",
				start.UTC().Format("2006-01-02 15:04"), tierName(tier), viewers,
				inSeconds(latency50), inSeconds(latency95), inSeconds(startup50), percent(ratio))
			return nil
		})
		if err != nil {
			return err
		}
		rows, err = pool.Query(ctx, reportTransportsOverTime, append(args, o.Every.String())...)
		if err != nil {
			return err
		}
		fmt.Fprintf(tw, "\nEvery %s, viewers by transport\n", shortDuration(o.Every))
		fmt.Fprint(tw, "from (UTC)\tviewers\tWebTransport\tWebSocket\tLL-HLS\tStage\tunknown\n")
		err = forEach(rows, func(row pgx.Rows) error {
			var start time.Time
			var n transportCounts
			if err := row.Scan(append([]any{&start}, n.fields()...)...); err != nil {
				return err
			}
			fmt.Fprintf(tw, "%s\t%s\n", start.UTC().Format("2006-01-02 15:04"), n)
			return nil
		})
		if err != nil {
			return err
		}
	}
	return tw.Flush()
}

// transportCounts are the columns of countTransports.
type transportCounts struct {
	viewers, webTransport, webSocket, hls, stage, unknown int64
}

func (n *transportCounts) fields() []any {
	return []any{&n.viewers, &n.webTransport, &n.webSocket, &n.hls, &n.stage, &n.unknown}
}

func (n transportCounts) String() string {
	return fmt.Sprintf("%d\t%d\t%d\t%d\t%d\t%d", n.viewers, n.webTransport, n.webSocket, n.hls, n.stage, n.unknown)
}

// writeTransports writes the transports viewers ended on per broadcast, then
// over all of them why.
func writeTransports(ctx context.Context, pool *pgxpool.Pool, w io.Writer, args []any) error {
	rows, err := pool.Query(ctx, reportTransports, args...)
	if err != nil {
		return err
	}
	fmt.Fprint(w, "\nViewers by the transport they ended on\n")
	fmt.Fprint(w, "broadcast\tviewers\tWebTransport\tWebSocket\tLL-HLS\tStage\tunknown\n")
	err = forEach(rows, func(row pgx.Rows) error {
		var broadcast string
		var n transportCounts
		if err := row.Scan(append([]any{&broadcast}, n.fields()...)...); err != nil {
			return err
		}
		fmt.Fprintf(w, "%s\t%s\n", broadcast, n)
		return nil
	})
	if err != nil {
		return err
	}
	if rows, err = pool.Query(ctx, reportCauses, args...); err != nil {
		return err
	}
	fmt.Fprint(w, "\nWhat kept them off a better transport\n")
	fmt.Fprint(w, "transport\tbecause\tviewers\tshare\tstartup p50\n")
	return forEach(rows, func(row pgx.Rows) error {
		var transport, cause string
		var viewers int64
		var share float64
		var startup50 *float64
		if err := row.Scan(&transport, &cause, &viewers, &share, &startup50); err != nil {
			return err
		}
		fmt.Fprintf(w, "%s\t%s\t%d\t%s\t%s\n", cmp.Or(transportNames[transport], transport),
			cmp.Or(cause, "-"), viewers, percent(&share), inSeconds(startup50))
		return nil
	})
}

// writeRelays writes the relays players left and where they went, or nothing
// when none did, as with a single relay.
func writeRelays(ctx context.Context, pool *pgxpool.Pool, w io.Writer, args []any) error {
	rows, err := pool.Query(ctx, reportRelays, args...)
	if err != nil {
		return err
	}
	header := "\nRelays that viewers left\nfrom\tto\tbecause\ttimes\tviewers\n"
	return forEach(rows, func(row pgx.Rows) error {
		var from, to, cause string
		var times, viewers int64
		if err := row.Scan(&from, &to, &cause, &times, &viewers); err != nil {
			return err
		}
		fmt.Fprintf(w, "%s%s\t%s\t%s\t%d\t%d\n", header, from, cmp.Or(to, "-"), cause, times, viewers)
		header = ""
		return nil
	})
}

// tierRow is one broadcast's row of reportTiers.
type tierRow struct {
	broadcast                                   string
	viewers, moq, hls, stage                    int64
	share                                       float64
	unsupported, timeout, errored, stalls, full int64
}

func tierShares(ctx context.Context, pool *pgxpool.Pool, args []any) ([]tierRow, error) {
	rows, err := pool.Query(ctx, reportTiers, args...)
	if err != nil {
		return nil, err
	}
	var out []tierRow
	err = forEach(rows, func(row pgx.Rows) error {
		var t tierRow
		if err := row.Scan(&t.broadcast, &t.viewers, &t.moq, &t.hls, &t.stage, &t.share,
			&t.unsupported, &t.timeout, &t.errored, &t.stalls, &t.full); err != nil {
			return err
		}
		out = append(out, t)
		return nil
	})
	return out, err
}

// qualityRow is one broadcast and tier's row of reportQuality. Times are seconds,
// nil when there was nothing to measure.
type qualityRow struct {
	broadcast, tier                 string
	viewers, rebuffers, fatal       int64
	startup50, startup95            *float64
	latency50, latency95, latency99 *float64
	ratio, stallsPerHour            *float64
}

func tierQuality(ctx context.Context, pool *pgxpool.Pool, args []any) ([]qualityRow, error) {
	rows, err := pool.Query(ctx, reportQuality, args...)
	if err != nil {
		return nil, err
	}
	var out []qualityRow
	err = forEach(rows, func(row pgx.Rows) error {
		var q qualityRow
		if err := row.Scan(&q.broadcast, &q.tier, &q.viewers, &q.startup50, &q.startup95,
			&q.latency50, &q.latency95, &q.latency99, &q.rebuffers, &q.ratio, &q.fatal, &q.stallsPerHour); err != nil {
			return err
		}
		out = append(out, q)
		return nil
	})
	return out, err
}

// Playback is how one broadcast's viewers got on in a window, the figures
// WriteReport prints for it.
type Playback struct {
	// Players by the tier they ended on; Stage is the front row.
	Viewers int64 `json:"viewers"`
	MoQ     int64 `json:"moq"`
	HLS     int64 `json:"hls"`
	Stage   int64 `json:"stage"`
	// Per tier, most direct first. Empty when no player sent anything.
	Tiers []TierPlayback `json:"tiers"`
}

// TierPlayback is what players measured on one tier. Delay is how far behind
// the live edge they played. A nil figure had nothing to measure.
type TierPlayback struct {
	Tier          string   `json:"tier"`
	Viewers       int64    `json:"viewers"`
	DelayP50      *float64 `json:"delay_p50_s"`
	DelayP95      *float64 `json:"delay_p95_s"`
	StallsPerHour *float64 `json:"stalls_per_viewer_hour"`
}

// Measure reads the playback of broadcast over [from, to) from the stored
// events.
func Measure(ctx context.Context, pool *pgxpool.Pool, broadcast string, from, to time.Time) (Playback, error) {
	p := Playback{Tiers: []TierPlayback{}}
	if broadcast == "" {
		return p, errors.New("measure: need a broadcast")
	}
	args := []any{from, to, broadcast}
	shares, err := tierShares(ctx, pool, args)
	if err != nil || len(shares) == 0 {
		return p, err
	}
	p.Viewers, p.MoQ, p.HLS, p.Stage = shares[0].viewers, shares[0].moq, shares[0].hls, shares[0].stage
	quality, err := tierQuality(ctx, pool, args)
	if err != nil {
		return p, err
	}
	for _, q := range quality {
		p.Tiers = append(p.Tiers, TierPlayback{
			Tier: q.tier, Viewers: q.viewers,
			DelayP50: q.latency50, DelayP95: q.latency95, StallsPerHour: q.stallsPerHour,
		})
	}
	return p, nil
}

// shortDuration shows d without zero minutes or seconds: 1h, 10m, 1h30m.
func shortDuration(d time.Duration) string {
	s := d.String()
	s, _ = strings.CutSuffix(s, "m0s")
	if s != d.String() {
		s += "m"
	}
	if trimmed, ok := strings.CutSuffix(s, "h0m"); ok {
		s = trimmed + "h"
	}
	return s
}

// forEach calls f for each row, then closes rows.
func forEach(rows pgx.Rows, f func(pgx.Rows) error) error {
	defer rows.Close()
	for rows.Next() {
		if err := f(rows); err != nil {
			return err
		}
	}
	return rows.Err()
}

// inSeconds shows v to the hundredth, or "-" when there was nothing to measure.
func inSeconds(v *float64) string {
	if v == nil {
		return "-"
	}
	return strconv.FormatFloat(*v, 'f', 2, 64)
}

// percent shows a share to a tenth of a percent, or "-".
func percent(v *float64) string {
	if v == nil {
		return "-"
	}
	return strconv.FormatFloat(*v*100, 'f', 1, 64) + "%"
}
