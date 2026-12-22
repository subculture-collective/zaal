package history

import (
	"context"
	"encoding/csv"
	"fmt"
	"log"
	"math"
	"net/http"
	"strconv"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
)

// The CSV downloads of the figures the desk shows. They hold counts and times
// only, and a figure nothing is known about is an empty cell, never zero.

// sendCSV answers with rows as a file to save. Callers build filename from
// dates and numbers only, so it needs no escaping.
func sendCSV(w http.ResponseWriter, filename string, rows [][]string) {
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="`+filename+`"`)
	if err := csv.NewWriter(w).WriteAll(rows); err != nil {
		log.Printf("history: send %s: %v", filename, err)
	}
}

func utc(at time.Time) string { return at.UTC().Format(time.RFC3339) }

func cell(n *int) string {
	if n == nil {
		return ""
	}
	return strconv.Itoa(*n)
}

// periodEnd is where the day, week (from Monday) or calendar month that holds
// start ends, at a midnight of start's time zone.
func periodEnd(start time.Time, group string) time.Time {
	y, m, d := start.Date()
	switch group {
	case "month":
		m, d = m+1, 1
	case "week":
		d += 7 - (int(start.Weekday())+6)%7
	default:
		d++
	}
	return time.Date(y, m, d, 0, 0, 0, 0, start.Location())
}

// periodRow adds up the streams that started in one period, as the desk's
// chart does (web/src/trends.ts). A period without a stream had no time,
// follows or chat messages, and no viewer figures.
func periodRow(start, end time.Time, streams []Stream) []string {
	var peak, follows, messages *int
	var viewers, seconds float64
	sampled, timed := 0, false
	add := func(sum **int, n *int) {
		if n == nil {
			return
		}
		if *sum == nil {
			*sum = new(int)
		}
		**sum += *n
	}
	inside := 0
	for _, s := range streams {
		if s.StartedAt.Before(start) || !s.StartedAt.Before(end) {
			continue
		}
		inside++
		add(&follows, s.Follows)
		add(&messages, s.ChatMessages)
		if s.PeakViewers != nil && (peak == nil || *s.PeakViewers > *peak) {
			peak = s.PeakViewers
		}
		// Each stream's average counts for as long as it was sampled.
		if s.AverageViewers != nil {
			sampled += s.Minutes
			viewers += *s.AverageViewers * float64(s.Minutes)
		}
		if length := s.EndedAt.Sub(s.StartedAt).Seconds(); s.Minutes > 0 && length > 0 {
			seconds += length
			timed = true
		}
	}
	average, length := "", ""
	if sampled > 0 {
		average = strconv.FormatFloat(viewers/float64(sampled), 'f', 2, 64)
	}
	switch {
	case inside == 0:
		follows, messages, length = new(int), new(int), "0"
	case timed:
		length = strconv.FormatFloat(math.Round(seconds), 'f', 0, 64)
	}
	return []string{utc(start), utc(end), strconv.Itoa(inside), average, cell(peak), cell(follows), length, cell(messages)}
}

// trendsCSV answers with one row for each day, week or month of [from, to). The
// periods are cut at the midnights of the time zone tz, which is the browser's
// on the desk, so that they match its chart.
func (r *Recorder) trendsCSV(user func(*http.Request) (*auth.User, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		broadcast, ok := reader(w, req, user)
		if !ok {
			return
		}
		from, to, ok := span(req)
		if !ok || from.IsZero() {
			readError(w, http.StatusBadRequest, "Send from and to as RFC 3339 times, up to a year apart.")
			return
		}
		q := req.URL.Query()
		group := q.Get("group")
		if group != "day" && group != "week" && group != "month" {
			readError(w, http.StatusBadRequest, "Send group as day, week or month.")
			return
		}
		// "Local" would be the server's zone, which means nothing to the reader.
		zone, err := time.LoadLocation(q.Get("tz"))
		if err != nil || q.Get("tz") == "Local" {
			readError(w, http.StatusBadRequest, "Send tz as a time zone name such as Europe/Paris, or leave it out for UTC.")
			return
		}
		streams, err := r.streams(req.Context(),
			" AND s.started_at >= $2 AND s.started_at < $3 GROUP BY s.id", broadcast, from, to)
		if err != nil {
			readFailed(w, err)
			return
		}
		rows := [][]string{{"Period start (UTC)", "Period end (UTC)", "Streams", "Average viewers",
			"Peak viewers", "Follows", "Time streamed (seconds)", "Chat messages"}}
		for start := from.In(zone); start.Before(to); {
			end := periodEnd(start, group)
			if end.After(to) {
				end = to
			}
			rows = append(rows, periodRow(start, end, streams))
			start = end.In(zone)
		}
		// The range is at most a year, so this is a few hundred rows.
		sendCSV(w, fmt.Sprintf("zaal-trends-by-%s-%s-to-%s.csv", group,
			from.In(zone).Format(time.DateOnly), to.In(zone).Add(-time.Second).Format(time.DateOnly)), rows)
	}
}

// minutesCSV answers with the minutes of one finished broadcast.
func (r *Recorder) minutesCSV(user func(*http.Request) (*auth.User, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, req *http.Request) {
		broadcast, ok := reader(w, req, user)
		if !ok {
			return
		}
		stream, ok := r.find(req.Context(), w, req, broadcast)
		if !ok {
			return
		}
		minutes, err := r.minutes(req.Context(), stream.ID)
		if err != nil {
			readFailed(w, err)
			return
		}
		rows := [][]string{{"Minute (UTC)", "Viewers", "Chat messages", "Follows", "Clips"}}
		for _, m := range minutes {
			rows = append(rows, []string{utc(m.At), strconv.Itoa(m.Viewers), cell(m.ChatMessages), cell(m.Follows), cell(m.Clips)})
		}
		sendCSV(w, fmt.Sprintf("zaal-stream-%s-minutes.csv", stream.StartedAt.UTC().Format("2006-01-02-1504")), rows)
	}
}

// find returns the broadcast's finished stream that the request's id names,
// answering the request itself when it cannot.
func (r *Recorder) find(ctx context.Context, w http.ResponseWriter, req *http.Request, broadcast string) (Stream, bool) {
	id, err := strconv.ParseInt(req.PathValue("id"), 10, 64)
	if err != nil {
		readError(w, http.StatusNotFound, "No such stream.")
		return Stream{}, false
	}
	found, err := r.streams(ctx, " AND s.id = $2 GROUP BY s.id", broadcast, id)
	if err != nil {
		readFailed(w, err)
		return Stream{}, false
	}
	if len(found) == 0 {
		readError(w, http.StatusNotFound, "No such stream.")
		return Stream{}, false
	}
	return found[0], true
}
