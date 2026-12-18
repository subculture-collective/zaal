package raid

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/channelname"
)

// A single statement records both views of the handoff. A manual entry
// belongs only to its author and never affects another streamer's history.
func (h *Handler) record(ctx context.Context, owner, peer, direction string, viewers int, category, title string, manual bool) error {
	_, err := h.db.Exec(ctx, `WITH sides(channel_id,peer_id,direction) AS (
 SELECT $1::uuid,$2::uuid,$3::text
 UNION ALL SELECT $2,$1,'in' WHERE NOT $7::boolean
 ), saved AS (
 INSERT INTO raid_channels(channel_id,peer_id,incoming,outgoing,last_in,last_out)
 SELECT channel_id,peer_id,(direction='in')::int,(direction='out')::int,
 CASE WHEN direction='in' THEN now() END, CASE WHEN direction='out' THEN now() END
 FROM sides ORDER BY channel_id
 ON CONFLICT(channel_id,peer_id) DO UPDATE SET
 incoming=raid_channels.incoming+excluded.incoming,outgoing=raid_channels.outgoing+excluded.outgoing,
 last_in=greatest(raid_channels.last_in,excluded.last_in),last_out=greatest(raid_channels.last_out,excluded.last_out)
 RETURNING channel_id,peer_id
 )
 INSERT INTO raids(channel_id,peer_id,direction,viewers,category,title,manual)
 SELECT channel_id,peer_id,direction,$4,$5,$6,$7 FROM saved JOIN sides USING(channel_id,peer_id)`, owner, peer, direction, viewers, category, title, manual)
	return err
}

func (h *Handler) history(w http.ResponseWriter, r *http.Request, u *auth.User) {
	owner := u.ID
	ctx := r.Context()
	fail := func(status int, msg string) { reply(w, status, map[string]string{"error": msg}) }
	if r.Method == "GET" {
		var data json.RawMessage
		err := h.db.QueryRow(ctx, `SELECT json_build_object('channels',coalesce((
 SELECT json_agg(c ORDER BY c.last DESC) FROM (
 SELECT lower(u.name) AS name,incoming,outgoing,last_in,last_out,greatest(last_in,last_out) AS last,tags,notes
 FROM raid_channels JOIN users u ON u.id=peer_id WHERE channel_id=$1) c),'[]'),
 'recent',coalesce((SELECT json_agg(e ORDER BY e.id DESC) FROM (
 SELECT r.id,lower(u.name) AS name,direction,viewers,category,title,manual,at
 FROM raids r JOIN users u ON u.id=peer_id WHERE channel_id=$1 ORDER BY r.id DESC LIMIT 50) e),'[]'))`, owner).Scan(&data)
		if err != nil {
			fail(500, "Could not read raid log.")
			return
		}
		reply(w, 200, data)
		return
	}
	var entry struct {
		Name, Direction, Category, Title, Notes string
		Viewers                                 int
		Tags                                    []string
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	if dec.Decode(&entry) != nil || dec.Decode(&struct{}{}) != io.EOF || !channelname.Valid(entry.Name) {
		fail(400, "Enter a channel name and a valid raid entry.")
		return
	}
	var peer string
	err := h.db.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND id<>$2 AND role IN ('streamer','admin')", entry.Name, owner).Scan(&peer)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(404, "Choose another streamer.")
		return
	}
	if err != nil {
		fail(500, "Could not find that channel.")
		return
	}
	if r.Method == "POST" {
		if (entry.Direction != "in" && entry.Direction != "out") || entry.Viewers < 0 || entry.Viewers > 2147483647 {
			fail(400, "Check direction and viewer count.")
			return
		}
		err = h.record(ctx, owner, peer, entry.Direction, entry.Viewers, entry.Category, entry.Title, true)
	} else {
		tags := []string{}
		for _, tag := range entry.Tags {
			if tag = strings.ToLower(strings.TrimSpace(tag)); tag != "" {
				tags = append(tags, tag)
			}
		}
		result, e := h.db.Exec(ctx, "UPDATE raid_channels SET tags=$3,notes=$4 WHERE channel_id=$1 AND peer_id=$2", owner, peer, tags, entry.Notes)
		if e == nil && result.RowsAffected() == 0 {
			fail(404, "No raids with this channel.")
			return
		}
		err = e
	}
	if err != nil {
		fail(500, "Could not save raid log.")
		return
	}
	w.WriteHeader(204)
}
