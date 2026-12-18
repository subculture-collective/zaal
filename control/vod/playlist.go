package vod

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/session"
)

type userPlaylist struct {
	ID         string         `json:"id"`
	Title      string         `json:"title"`
	Visibility string         `json:"visibility"`
	Owner      bool           `json:"owner"`
	Items      []playlistItem `json:"items,omitempty"`
}

type playlistItem struct {
	ID        int64  `json:"id"`
	ClipID    string `json:"clip_id,omitempty"`
	Title     string `json:"title,omitempty"`
	Broadcast string `json:"broadcast,omitempty"`
	Recording string `json:"recording,omitempty"`
	Start     int64  `json:"start_ms"`
	End       int64  `json:"end_ms"`
}

func (c *Clips) playlistRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/playlists", c.playlists)
	mux.HandleFunc("GET /api/playlists/{list}", c.playlists)
	write := http.NewCrossOriginProtection().Handler(http.HandlerFunc(c.changePlaylist))
	for _, route := range []string{"POST /api/playlists", "PATCH /api/playlists/{list}", "DELETE /api/playlists/{list}",
		"POST /api/playlists/{list}/items", "PATCH /api/playlists/{list}/items/{item}", "DELETE /api/playlists/{list}/items/{item}"} {
		mux.Handle(route, write)
	}
}

var missingPlaylist = &httpError{http.StatusNotFound, "no such playlist"}

func (c *Clips) playlists(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("list")
	viewer, err := c.viewer(r)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	// A direct link also admits unlisted lists. The index includes public
	// playlists and the viewer's own lists, even if they are private.
	rows, err := c.db.Query(ctx, `SELECT id,title,visibility,owner_id::text=$1 FROM playlists
 WHERE ($2='' OR id=$2) AND (owner_id::text=$1 OR visibility='public'
 OR ($2<>'' AND visibility='unlisted')) ORDER BY created_at DESC,id`, viewer, id)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	lists, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (userPlaylist, error) {
		var p userPlaylist
		err := row.Scan(&p.ID, &p.Title, &p.Visibility, &p.Owner)
		return p, err
	})
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	if id == "" {
		respond(w, map[string]any{"playlists": lists, "signed_in": viewer != ""})
		return
	}
	if len(lists) == 0 {
		c.vod.fail(w, r, missingPlaylist)
		return
	}
	p := lists[0]
	rows, err = c.db.Query(ctx, `SELECT i.id,coalesce(i.clip_id,''),coalesce(c.title,''),coalesce(i.broadcast,c.broadcast),
 coalesce(i.recording,''),coalesce(i.start_ms,0),coalesce(i.end_ms,0)
 FROM playlist_items i LEFT JOIN clips c ON c.id=i.clip_id
 WHERE i.playlist_id=$1 AND c.hidden_at IS NULL AND c.gone_at IS NULL ORDER BY i.position`, id)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	p.Items, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (playlistItem, error) {
		var item playlistItem
		err := row.Scan(&item.ID, &item.ClipID, &item.Title, &item.Broadcast, &item.Recording, &item.Start, &item.End)
		return item, err
	})
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	respond(w, p)
}

func readJSON(w http.ResponseWriter, r *http.Request, body any) error {
	if media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); media != "application/json" {
		return &httpError{415, "send application/json"}
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(body); err != nil {
		return &httpError{400, "invalid JSON body"}
	}
	return nil
}

func (c *Clips) changePlaylist(w http.ResponseWriter, r *http.Request) {
	user, err := c.requireViewer(r)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	ctx, id := r.Context(), r.PathValue("list")
	var req struct {
		playlistItem
		Visibility string `json:"visibility"`
		Direction  string `json:"direction"`
	}
	if r.Method != http.MethodDelete {
		if err := readJSON(w, r, &req); err != nil {
			c.vod.fail(w, r, err)
			return
		}
	}
	err = pgx.BeginFunc(ctx, c.db, func(tx pgx.Tx) error {
		if id != "" {
			// Serialize edits, including the capacity check, for this playlist.
			err := tx.QueryRow(ctx, "SELECT id FROM playlists WHERE id=$1 AND owner_id=$2 FOR UPDATE", id, user).Scan(&id)
			if errors.Is(err, pgx.ErrNoRows) {
				return missingPlaylist
			}
			if err != nil {
				return err
			}
		}
		if item := r.PathValue("item"); item != "" {
			key, err := strconv.ParseInt(item, 10, 64)
			if err != nil {
				return &httpError{400, "invalid item"}
			}
			if r.Method == http.MethodDelete {
				_, err = tx.Exec(ctx, "DELETE FROM playlist_items WHERE playlist_id=$1 AND id=$2", id, key)
				return err
			}
			if req.Direction != "up" && req.Direction != "down" {
				return &httpError{400, "choose up or down"}
			}
			// Swap with the adjacent visible item, even across a hidden clip.
			_, err = tx.Exec(ctx, `WITH visible AS (
 SELECT i.id,i.position,CASE WHEN $3='up' THEN lag(i.position) OVER w ELSE lead(i.position) OVER w END AS adjacent
 FROM playlist_items i LEFT JOIN clips c ON c.id=i.clip_id
 WHERE playlist_id=$1 AND c.hidden_at IS NULL AND c.gone_at IS NULL WINDOW w AS (ORDER BY i.position)
 ) UPDATE playlist_items i SET position=CASE WHEN i.id=$2 THEN v.adjacent ELSE v.position END
 FROM visible v WHERE v.id=$2 AND v.adjacent IS NOT NULL AND i.playlist_id=$1 AND i.position IN (v.position,v.adjacent)`, id, key, req.Direction)
			return err
		}
		if r.Method == http.MethodDelete {
			_, err := tx.Exec(ctx, "DELETE FROM playlists WHERE id=$1", id)
			return err
		}
		if r.Method == http.MethodPost && id != "" {
			return c.addItem(r, tx, id, req.playlistItem)
		}
		title := strings.TrimSpace(req.Title)
		if err := checkTitle(title); err != nil {
			return err
		}
		if req.Visibility != "public" && req.Visibility != "private" && req.Visibility != "unlisted" {
			return &httpError{400, "choose public, private or unlisted"}
		}
		if id == "" {
			id = rand.Text()
			_, err := tx.Exec(ctx, "INSERT INTO playlists(id,owner_id,title,visibility) VALUES ($1,$2,$3,$4)", id, user, title, req.Visibility)
			return err
		}
		_, err := tx.Exec(ctx, "UPDATE playlists SET title=$2,visibility=$3 WHERE id=$1", id, title, req.Visibility)
		return err
	})
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	respond(w, map[string]string{"id": id})
}

func (c *Clips) addItem(r *http.Request, tx pgx.Tx, id string, item playlistItem) error {
	ctx := r.Context()
	// Don't let invisible entries take up the owner's last slot.
	if _, err := tx.Exec(ctx, `DELETE FROM playlist_items i USING clips c WHERE i.playlist_id=$1
 AND c.id=i.clip_id AND (c.hidden_at IS NOT NULL OR c.gone_at IS NOT NULL)`, id); err != nil {
		return err
	}
	var count, next int
	if err := tx.QueryRow(ctx, "SELECT count(*),coalesce(max(position),0)+1 FROM playlist_items WHERE playlist_id=$1", id).Scan(&count, &next); err != nil {
		return err
	}
	if count >= 500 {
		return &httpError{409, "a playlist holds at most 500 items"}
	}
	if item.ClipID != "" {
		tag, err := tx.Exec(ctx, `INSERT INTO playlist_items(playlist_id,position,clip_id)
 SELECT $1,$2,id FROM clips WHERE id=$3 AND hidden_at IS NULL AND gone_at IS NULL FOR SHARE`, id, next, item.ClipID)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return &httpError{404, "no such clip"}
		}
		return nil
	}
	if !session.ValidBroadcast(item.Broadcast) || !recordingName.MatchString(item.Recording) || item.Start < 0 || item.End <= item.Start {
		return &httpError{400, "choose a recording and a valid time range"}
	}
	if c.vod.store == nil {
		return &httpError{503, "recordings are not configured"}
	}
	index, err := c.vod.finishedIndex(ctx, item.Broadcast, item.Recording, sourceRendition)
	if err != nil {
		return err
	}
	if item.End > playable(index.Segments).Milliseconds() {
		return &httpError{400, "end time exceeds the recording"}
	}
	_, err = tx.Exec(ctx, `INSERT INTO playlist_items(playlist_id,position,broadcast,recording,start_ms,end_ms)
 VALUES ($1,$2,$3,$4,$5,$6)`, id, next, item.Broadcast, item.Recording, item.Start, item.End)
	return err
}
