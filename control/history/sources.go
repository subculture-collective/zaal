package history

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// maxSources is the most rows of one list. Anyone can claim to come from any
// domain, so the outside sites have no natural bound.
const maxSources = 20

type sourceCount struct {
	Source  string `json:"source"`
	Domain  string `json:"domain,omitempty"`
	Viewers int    `json:"viewers"`
}

type streamSources struct {
	Title     string        `json:"title"`
	StartedAt time.Time     `json:"started_at"`
	EndedAt   *time.Time    `json:"ended_at"`
	Sources   []sourceCount `json:"sources"`
}

type sourcesReply struct {
	// Total adds up Streams.
	Total   []sourceCount   `json:"total"`
	Streams []streamSources `json:"streams"`
}

func sources(ctx context.Context, db *pgxpool.Pool, broadcast string) (sourcesReply, error) {
	reply := sourcesReply{Streams: []streamSources{}}
	streams, err := latest(ctx, db, broadcast)
	if err != nil {
		return reply, err
	}
	count := func(ids []int64) ([]sourceCount, error) {
		rows, err := db.Query(ctx, `SELECT source, domain, sum(viewers)::int FROM broadcast_sources
			WHERE session_id = ANY($1) GROUP BY source, domain ORDER BY 3 DESC, source, domain LIMIT $2`, ids, maxSources)
		if err != nil {
			return nil, err
		}
		return pgx.CollectRows(rows, pgx.RowToStructByPos[sourceCount])
	}
	ids := []int64{}
	for _, s := range streams {
		ids = append(ids, s.id)
		counts, err := count([]int64{s.id})
		if err != nil {
			return reply, err
		}
		reply.Streams = append(reply.Streams, streamSources{s.Title, s.StartedAt, s.EndedAt, counts})
	}
	reply.Total, err = count(ids)
	return reply, err
}
