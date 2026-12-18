package vod

import (
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
)

type tag struct {
	Slug   string `json:"slug"`
	Name   string `json:"name"`
	Parent string `json:"parent,omitempty"`
}

var tagBreak = regexp.MustCompile(`[^\p{L}\p{N}]+`)

func tagName(raw string) (tag, error) {
	name := strings.Join(strings.Fields(raw), " ")
	slug := strings.Trim(tagBreak.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if slug == "" || utf8.RuneCountInString(name) > 40 {
		return tag{}, &httpError{400, "use 1 to 40 characters including a letter or number"}
	}
	return tag{Slug: slug, Name: name}, nil
}

func tagResponse(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(value)
}

func tagBody(w http.ResponseWriter, r *http.Request, body any) error {
	if media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); media != "application/json" {
		return &httpError{415, "send application/json"}
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(body); err != nil {
		return &httpError{400, "invalid JSON body"}
	}
	return nil
}

func (c *Clips) tagRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/clips/{id}/tags", c.clipTags)
	protect := http.NewCrossOriginProtection()
	mux.Handle("POST /api/clips/{id}/tags", protect.Handler(http.HandlerFunc(c.clipTags)))
	mux.Handle("DELETE /api/clips/{id}/tags/{slug}", protect.Handler(http.HandlerFunc(c.clipTags)))
	mux.HandleFunc("GET /api/tags/{slug}", c.tagPage)
	mux.Handle("PATCH /api/tags/{slug}", protect.Handler(http.HandlerFunc(c.manageTag)))
}

func (c *Clips) mayTag(r *http.Request, viewer string, clip *Clip, stored *storedClip) (bool, error) {
	if viewer == "" || stored.hidden {
		return false, nil
	}
	if viewer == stored.userID {
		return true, nil
	}
	var channel string
	err := c.db.QueryRow(r.Context(), "SELECT id FROM users WHERE lower(name)||'.hang'=$1", clip.Broadcast).Scan(&channel)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return auth.CanModerate(r.Context(), c.db, viewer, channel)
}

func (c *Clips) clipTags(w http.ResponseWriter, r *http.Request) {
	ctx, id := r.Context(), r.PathValue("id")
	viewer, err := c.viewer(r)
	if err == nil && viewer == "" && r.Method != http.MethodGet {
		err = &httpError{401, "sign in first"}
	}
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	clip, stored, err := c.load(ctx, id)
	if err == nil {
		err = c.visible(r, stored)
	}
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	allowed, err := c.mayTag(r, viewer, clip, stored)
	if err == nil && r.Method != http.MethodGet && !allowed {
		err = &httpError{403, "you cannot edit tags on this clip"}
	}
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	switch r.Method {
	case http.MethodPost:
		var req struct {
			Name string `json:"name"`
		}
		if err = tagBody(w, r, &req); err == nil {
			var t tag
			if t, err = tagName(req.Name); err == nil {
				err = c.addTag(r, id, t)
			}
		}
	case http.MethodDelete:
		_, err = c.db.Exec(ctx, "DELETE FROM clip_tags WHERE clip_id=$1 AND slug=$2", id, r.PathValue("slug"))
	}
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	rows, err := c.db.Query(ctx, `SELECT slug,name,coalesce(parent,'') FROM tags JOIN clip_tags USING(slug)
 WHERE clip_id=$1 AND NOT blocked ORDER BY slug`, id)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	tags, err := pgx.CollectRows(rows, pgx.RowToStructByPos[tag])
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	result := map[string]any{"tags": tags, "can_edit": allowed}
	if allowed && len(tags) < 5 {
		suggestions, err := c.suggestTags(r, clip)
		if err != nil {
			c.vod.fail(w, r, err)
			return
		}
		result["suggestions"] = suggestions
	}
	tagResponse(w, result)
}

type suggestion struct {
	Slug  string `json:"slug"`
	Name  string `json:"name"`
	Input string `json:"input"`
}

// Mix the category and title with tags used on visible clips from this channel.
// Existing tags keep their slug even if an admin changed the display name.
func (c *Clips) suggestTags(r *http.Request, clip *Clip) ([]suggestion, error) {
	slugs, names := []string{}, []string{}
	for _, raw := range append([]string{clip.Category}, tagBreak.Split(clip.Title, -1)...) {
		if t, err := tagName(raw); err == nil {
			slugs = append(slugs, t.Slug)
			names = append(names, t.Name)
		}
	}
	rows, err := c.db.Query(r.Context(), `WITH candidates AS (
 SELECT slug,name,ord AS priority FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS words(slug,name,ord)
 UNION ALL
 SELECT slug,NULL,3 + row_number() OVER (ORDER BY count(*) DESC,slug)
 FROM clip_tags JOIN clips ON clips.id=clip_id
 WHERE broadcast=$3 AND hidden_at IS NULL AND gone_at IS NULL GROUP BY slug
 ), ranked AS (
 SELECT DISTINCT ON (slug) slug,coalesce(t.name,c.name) AS name,coalesce(t.slug,c.name) AS input,priority
 FROM candidates c LEFT JOIN tags t USING(slug)
 WHERE t.blocked IS NOT TRUE AND NOT EXISTS (SELECT FROM clip_tags WHERE clip_id=$4 AND slug=c.slug)
 ORDER BY slug,priority
 ) SELECT slug,name,input FROM ranked ORDER BY priority,slug LIMIT 5`, slugs, names, clip.Broadcast, clip.ID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[suggestion])
}

func (c *Clips) addTag(r *http.Request, id string, t tag) error {
	ctx := r.Context()
	return pgx.BeginFunc(ctx, c.db, func(tx pgx.Tx) error {
		// Serialize additions on this clip. A merge can still take the key-share
		// lock it needs for the foreign key while it holds the taxonomy lock.
		var visible bool
		err := tx.QueryRow(ctx, "SELECT true FROM clips WHERE id=$1 AND hidden_at IS NULL AND gone_at IS NULL FOR NO KEY UPDATE", id).Scan(&visible)
		if errors.Is(err, pgx.ErrNoRows) {
			return &httpError{404, "no such clip"}
		}
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO tags(slug,name) VALUES ($1,$2) ON CONFLICT DO NOTHING", t.Slug, t.Name); err != nil {
			return err
		}
		var blocked bool
		if err = tx.QueryRow(ctx, "SELECT blocked FROM tags WHERE slug=$1 FOR SHARE", t.Slug).Scan(&blocked); err != nil {
			return err
		}
		if blocked {
			return &httpError{409, "this tag is blocked"}
		}
		if _, err = tx.Exec(ctx, "INSERT INTO clip_tags(clip_id,slug) VALUES ($1,$2) ON CONFLICT DO NOTHING", id, t.Slug); err != nil {
			return err
		}
		var count int
		if err = tx.QueryRow(ctx, "SELECT count(*) FROM clip_tags WHERE clip_id=$1", id).Scan(&count); err != nil {
			return err
		}
		if count > 5 {
			return &httpError{409, "a clip can have at most five tags"}
		}
		return nil
	})
}

func (c *Clips) tagPage(w http.ResponseWriter, r *http.Request) {
	ctx, slug := r.Context(), r.PathValue("slug")
	viewer, err := c.viewer(r)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	var t tag
	var admin bool
	err = c.db.QueryRow(ctx, `SELECT slug,name,coalesce(parent,''),EXISTS(SELECT FROM users WHERE id::text=$2 AND role='admin')
 FROM tags WHERE slug=$1 AND NOT blocked`, slug, viewer).Scan(&t.Slug, &t.Name, &t.Parent, &admin)
	if errors.Is(err, pgx.ErrNoRows) {
		err = &httpError{404, "no such tag"}
	}
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	if r.URL.Query().Has("metadata") {
		tagResponse(w, map[string]any{"tag": t, "admin": admin})
		return
	}
	offset := 0
	if r.URL.Query().Has("offset") {
		offset, err = strconv.Atoi(r.URL.Query().Get("offset"))
		if err != nil || offset < 0 {
			c.vod.fail(w, r, &httpError{400, "invalid offset"})
			return
		}
	}
	rows, err := c.db.Query(ctx, `SELECT c.id,c.title,c.broadcast,u.name FROM clips c JOIN users u ON c.user_id=u.id
 JOIN clip_tags ct ON ct.clip_id=c.id WHERE ct.slug=$1 AND c.hidden_at IS NULL AND c.gone_at IS NULL
 ORDER BY c.created_at DESC,c.id LIMIT 21 OFFSET $2`, slug, offset)
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	type match struct {
		ID        string `json:"id"`
		Title     string `json:"title"`
		Broadcast string `json:"broadcast"`
		By        string `json:"by"`
	}
	clips, err := pgx.CollectRows(rows, pgx.RowToStructByPos[match])
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	tagResponse(w, map[string]any{"tag": t, "admin": admin, "clips": clips[:min(len(clips), 20)], "more": len(clips) > 20})
}

// The slug stays stable on rename. A merge or block retires it so that a
// subsequent addition cannot silently recreate the old tag.
func (c *Clips) manageTag(w http.ResponseWriter, r *http.Request) {
	ctx, slug := r.Context(), r.PathValue("slug")
	viewer, err := c.viewer(r)
	if err == nil && viewer == "" {
		err = &httpError{401, "sign in first"}
	}
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	var admin bool
	err = c.db.QueryRow(ctx, "SELECT EXISTS (SELECT FROM users WHERE id=$1 AND role='admin')", viewer).Scan(&admin)
	if err == nil && !admin {
		err = &httpError{403, "only admins can change tags"}
	}
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	var req struct {
		Name   string  `json:"name"`
		Parent *string `json:"parent"`
		Merge  string  `json:"merge_into"`
		Block  bool    `json:"block"`
	}
	if err := tagBody(w, r, &req); err != nil {
		c.vod.fail(w, r, err)
		return
	}
	err = pgx.BeginFunc(ctx, c.db, func(tx pgx.Tx) error {
		// Serialise taxonomy edits with additions, including cycle checks.
		if _, err := tx.Exec(ctx, "LOCK TABLE tags IN SHARE ROW EXCLUSIVE MODE"); err != nil {
			return err
		}
		var active bool
		if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tags WHERE slug=$1 AND NOT blocked)", slug).Scan(&active); err != nil {
			return err
		}
		if !active {
			return &httpError{404, "no such tag"}
		}
		if req.Merge != "" && req.Block || (req.Merge != "" || req.Block) && (req.Name != "" || req.Parent != nil) {
			return &httpError{400, "choose one of edit, merge or block"}
		}
		if req.Merge != "" || req.Block {
			if req.Merge != "" {
				if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT FROM tags WHERE slug=$1 AND NOT blocked)", req.Merge).Scan(&active); err != nil {
					return err
				}
				if !active || req.Merge == slug {
					return &httpError{400, "choose a different active tag"}
				}
				if _, err := tx.Exec(ctx, `INSERT INTO clip_tags(clip_id,slug)
 SELECT clip_id,$2 FROM clip_tags WHERE slug=$1 ON CONFLICT DO NOTHING`, slug, req.Merge); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, "DELETE FROM clip_tags WHERE slug=$1", slug); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, "UPDATE tags SET parent=NULL WHERE parent=$1", slug); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, "UPDATE tags SET blocked=true,parent=NULL WHERE slug=$1", slug)
			return err
		}
		if req.Name == "" && req.Parent == nil {
			return &httpError{400, "supply a name or parent"}
		}
		if req.Name != "" {
			t, err := tagName(req.Name)
			if err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, "UPDATE tags SET name=$2 WHERE slug=$1", slug, t.Name); err != nil {
				return err
			}
		}
		if req.Parent != nil {
			if *req.Parent != "" {
				var valid bool
				if err := tx.QueryRow(ctx, `WITH RECURSIVE ancestors AS (
 SELECT slug,parent FROM tags WHERE slug=$1 AND NOT blocked
 UNION SELECT t.slug,t.parent FROM tags t JOIN ancestors a ON a.parent=t.slug
 ) SELECT count(*)>0 AND count(*) FILTER(WHERE slug=$2)=0 FROM ancestors`, *req.Parent, slug).Scan(&valid); err != nil {
					return err
				}
				if !valid {
					return &httpError{400, "choose an active parent outside this tag's descendants"}
				}
			}
			_, err := tx.Exec(ctx, "UPDATE tags SET parent=nullif($2,'') WHERE slug=$1", slug, *req.Parent)
			return err
		}
		return nil
	})
	if err != nil {
		c.vod.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
