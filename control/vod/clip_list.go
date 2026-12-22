package vod

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/subculture-collective/zaal/control/session"
)

const (
	defaultClipList = 20
	maxClipList     = 100
	// maxCategory bounds the category filter, which is free text.
	maxCategory = 128
	// maxClipChannels bounds how many channels one list may name.
	maxClipChannels = 100
)

// clipWindows maps the window parameter to how far back it reaches; "all" is
// no limit.
var clipWindows = map[string]time.Duration{
	"24h": 24 * time.Hour,
	"7d":  7 * 24 * time.Hour,
	"30d": 30 * 24 * time.Hour,
	"all": 0,
}

// clipList is what GET /api/clips answers.
type clipList struct {
	Clips []Clip `json:"clips"`
	Next  string `json:"next,omitempty"`
}

// Keep the age calculation and window fixed across pages. The last item's
// rank and tie breakers still work when that item has been removed.
type clipCursor struct {
	AsOf    time.Time
	Score   float64
	Created time.Time
	ID      string
	Sort    string
}

// list ranks visible clips across the site or within a channel, category or tag.
func (c *Clips) list(w http.ResponseWriter, r *http.Request) {
	h := c.vod
	q := r.URL.Query()
	category := q.Get("category")
	// No channel, or an empty one, is every channel.
	var channels []string
	for _, channel := range q["channel"] {
		if channel != "" {
			channels = append(channels, channel)
		}
	}
	window, sort := q.Get("window"), q.Get("sort")
	if window == "" {
		window = "all"
	}
	if sort == "" {
		sort = "recent"
	}
	limit, offset := defaultClipList, 0
	var err error
	span, knownWindow := clipWindows[window]
	switch {
	case len(channels) > maxClipChannels:
		err = &httpError{http.StatusBadRequest, "channel: need at most " + strconv.Itoa(maxClipChannels)}
	case slices.ContainsFunc(channels, func(name string) bool { return !session.ValidBroadcast(name) }):
		err = &httpError{http.StatusBadRequest, "channel: need a name such as alice.hang"}
	case len(category) > maxCategory:
		err = &httpError{http.StatusBadRequest, "category: too long"}
	case !knownWindow:
		err = &httpError{http.StatusBadRequest, "window: need 24h, 7d, 30d or all"}
	case sort != "top" && sort != "recent" && sort != "new" && sort != "hot" && sort != "views":
		err = &httpError{http.StatusBadRequest, "sort: need hot, top, new or views"}
	}
	if err == nil && q.Has("limit") {
		if limit, err = strconv.Atoi(q.Get("limit")); err != nil || limit < 1 || limit > maxClipList {
			err = &httpError{http.StatusBadRequest, "limit: need 1 to " + strconv.Itoa(maxClipList)}
		}
	}
	if err == nil && q.Has("offset") {
		if offset, err = strconv.Atoi(q.Get("offset")); err != nil || offset < 0 {
			err = &httpError{http.StatusBadRequest, "offset: need 0 or more"}
		}
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	now := h.now()
	var cursor clipCursor
	if q.Has("cursor") {
		raw, decodeErr := base64.RawURLEncoding.DecodeString(q.Get("cursor"))
		if decodeErr != nil || len(raw) > 512 || json.Unmarshal(raw, &cursor) != nil ||
			cursor.Sort != sort || cursor.ID == "" || cursor.AsOf.After(now) || cursor.AsOf.IsZero() ||
			cursor.Created.IsZero() || cursor.Created.After(cursor.AsOf) || offset != 0 {
			h.fail(w, r, &httpError{400, "invalid cursor"})
			return
		}
	} else {
		cursor = clipCursor{AsOf: now, Sort: sort}
	}
	var favouriteOf *string
	if q.Has("favourites") {
		id, err := c.requireViewer(r)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		favouriteOf = &id
	}
	var madeBy *string
	if q.Has("mine") {
		id, err := c.requireViewer(r)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		madeBy = &id
	}
	var since *time.Time
	if span > 0 {
		t := cursor.AsOf.Add(-span)
		since = &t
	}
	rows, err := c.db.Query(r.Context(), `WITH ranked AS (
 SELECT c.id,c.broadcast,c.recording,u.name,c.started_at,c.duration_ms,c.created_at,c.views,c.category,c.title,
 CASE WHEN $9 IN ('top','hot') THEN
   (SELECT count(*) FROM clip_reactions WHERE clip_id=c.id AND kind='vote' AND created_at <= $8)::float8 /
   CASE WHEN $9='hot' THEN 2+extract(epoch FROM ($8::timestamptz-c.created_at))/3600 ELSE 1 END
 WHEN $9='views' THEN c.views::float8
 ELSE 0 END AS score
 FROM clips c JOIN users u ON u.id=c.user_id
 WHERE c.gone_at IS NULL AND c.hidden_at IS NULL AND c.deleted_at IS NULL
 AND ($1::text[] IS NULL OR c.broadcast = ANY($1)) AND ($2 = '' OR regexp_replace(lower(btrim(c.category)), '[[:space:]-]+', '-', 'g') = $2)
 AND ($3::timestamptz IS NULL OR c.created_at >= $3) AND c.created_at <= $8
 AND ($6::uuid IS NULL OR EXISTS (SELECT FROM clip_reactions WHERE clip_id=c.id AND user_id=$6 AND kind='favourite'))
 AND ($7='' OR EXISTS (SELECT FROM clip_tags JOIN tags USING(slug) WHERE clip_id=c.id AND slug=$7 AND NOT blocked))
 AND ($13::uuid IS NULL OR c.user_id=$13)
 )
 SELECT * FROM ranked
 WHERE $10='' OR (score,created_at)<($11,$12) OR (score=$11 AND created_at=$12 AND id>$10)
 ORDER BY score DESC,created_at DESC,id LIMIT $4 OFFSET $5`, channels, categorySlug(category), since, limit+1, offset, favouriteOf, q.Get("tag"), cursor.AsOf, sort, cursor.ID, cursor.Score, cursor.Created, madeBy)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	defer rows.Close()
	list := clipList{Clips: []Clip{}}
	for rows.Next() {
		if len(list.Clips) == limit {
			raw, err := json.Marshal(cursor)
			if err != nil {
				h.fail(w, r, err)
				return
			}
			list.Next = base64.RawURLEncoding.EncodeToString(raw)
			break
		}
		var clip Clip
		var cat *string
		if err := rows.Scan(&clip.ID, &clip.Broadcast, &clip.Recording, &clip.By, &clip.StartedAt, &clip.DurationMS,
			&clip.CreatedAt, &clip.Views, &cat, &clip.Title, &cursor.Score); err != nil {
			h.fail(w, r, err)
			return
		}
		if cat != nil {
			clip.Category = *cat
		}
		clip.Playlist = "/api/clips/" + clip.ID + "/index.m3u8"
		clip.Page = "/clips/" + clip.ID
		clip.Poster = "/api/clips/" + clip.ID + "/poster.jpg"
		cursor.Created, cursor.ID = clip.CreatedAt, clip.ID
		list.Clips = append(list.Clips, clip)
	}
	if err := rows.Err(); err != nil {
		h.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(list)
}
