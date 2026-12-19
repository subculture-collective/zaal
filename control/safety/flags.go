package safety

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type change struct {
	Share       uuid.UUID  `json:"share"`
	Audiences   []audience `json:"audiences"`
	Explanation string     `json:"explanation"`
	Action      string     `json:"action"`
	ID          int64      `json:"id"`
	Messages    []string   `json:"messages"`
	Category    string     `json:"category"`
	Context     string     `json:"context"`
	Label       string     `json:"label"`
	Days        int        `json:"days"`
}

var badChange = errors.New("check the selection, flag or link details and refresh the log")

func decodeChange(w http.ResponseWriter, r *http.Request, c *change) bool {
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return media == "application/json" && json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536)).Decode(c) == nil
}

func manage(w http.ResponseWriter, r *http.Request, db *pgxpool.Pool, room, actor string) {
	var c change
	if !decodeChange(w, r, &c) {
		w.WriteHeader(400)
		return
	}
	ctx := r.Context()
	var token string
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		switch c.Action {
		case "publish":
			return publish(ctx, tx, room, c)
		case "unshare", "report", "watching", "dismissed":
			return changeDelivery(ctx, tx, room, actor, c)
		case "renew", "withdraw", "revoke":
			sql := `UPDATE chatter_flags SET expires_at=now()+interval '2160 hours' WHERE channel_id=$1 AND id=$2 AND withdrawn_at IS NULL AND expires_at>now()`
			if c.Action == "withdraw" {
				sql = `UPDATE chatter_flags SET withdrawn_at=now() WHERE channel_id=$1 AND id=$2 AND withdrawn_at IS NULL AND expires_at>now()`
			} else if c.Action == "revoke" {
				sql = `DELETE FROM safety_shares WHERE channel_id=$1 AND id=$2`
			}
			tag, err := tx.Exec(ctx, sql, room, c.ID)
			if err == nil && tag.RowsAffected() != 1 {
				return badChange
			}
			return err
		case "flag", "messages", "record":
			// Bind to immutable logged messages, never to a client-provided account or body.
			if len(c.Messages) < 1 || len(c.Messages) > 100 || (c.Action == "record" && len(c.Messages) != 1) {
				return badChange
			}
			var viewer string
			err := tx.QueryRow(ctx, `SELECT user_id FROM (
 SELECT id,user_id FROM safety_messages m WHERE channel_id=$1 AND id=ANY($2) AND `+visible+`
 ORDER BY id FOR UPDATE) selected GROUP BY user_id HAVING count(*)=$3`, room, c.Messages, len(c.Messages)).Scan(&viewer)
			if errors.Is(err, pgx.ErrNoRows) {
				return badChange
			}
			if err != nil {
				return err
			}
			if c.Action == "flag" {
				return flag(ctx, tx, room, viewer, actor, c)
			}
			token, err = share(ctx, tx, room, viewer, c)
			return err
		default:
			return badChange
		}
	})
	if errors.Is(err, badChange) {
		_ = response.WriteJSON(w, 400, map[string]string{"error": err.Error()})
	} else if err != nil {
		w.WriteHeader(500)
	} else if token != "" {
		_ = response.WriteJSON(w, 201, map[string]string{"token": token})
	} else {
		w.WriteHeader(204)
	}
}

// Even between sweeps, an old message needs at least one unpurged flag.
const visible = `(m.sent_at>=now()-interval '720 hours' OR EXISTS (
 SELECT FROM chatter_flag_messages e JOIN chatter_flags f ON f.id=e.flag_id
 WHERE e.message_id=m.id AND COALESCE(f.withdrawn_at,f.expires_at)>now()-interval '720 hours'))`

func flag(ctx context.Context, tx pgx.Tx, room, viewer, actor string, c change) error {
	if !slices.Contains([]string{"harassment", "hate", "spam", "ban evasion", "doxxing", "other"}, c.Category) ||
		utf8.RuneCountInString(c.Context) > 4000 || strings.ContainsRune(c.Context, 0) || strings.Contains(c.Context, tokenPrefix) {
		return badChange
	}
	var id int64
	err := tx.QueryRow(ctx, `INSERT INTO chatter_flags(channel_id,user_id,author_id,category,context)
 VALUES($1,$2,$3,$4,$5) RETURNING id`, room, viewer, actor, c.Category, c.Context).Scan(&id)
	if err != nil {
		return err
	}
	// Keep the original flag_id marker for older controld cleanup jobs.
	_, err = tx.Exec(ctx, `WITH attached AS (
 UPDATE safety_messages SET flag_id=$1 WHERE channel_id=$2 AND user_id=$3 AND id=ANY($4) RETURNING id)
 INSERT INTO chatter_flag_messages SELECT $1,id FROM attached`, id, room, viewer, c.Messages)
	return err
}

const tokenPrefix = "zaal_watch_"

func share(ctx context.Context, tx pgx.Tx, room, viewer string, c change) (string, error) {
	c.Label = strings.TrimSpace(c.Label)
	if c.Label == "" || utf8.RuneCountInString(c.Label) > 100 || strings.ContainsRune(c.Label, 0) || strings.Contains(c.Label, tokenPrefix) || c.Days < 1 || c.Days > 30 {
		return "", badChange
	}
	raw := make([]byte, 32)
	_, _ = rand.Read(raw)
	token := tokenPrefix + base64.RawURLEncoding.EncodeToString(raw)
	sum := sha256.Sum256([]byte(token))
	var id int64
	err := tx.QueryRow(ctx, `INSERT INTO safety_shares(channel_id,user_id,label,record,token_hash,expires_at)
 VALUES($1,$2,$3,$4,$5,now()+$6::int*interval '24 hours') RETURNING id`, room, viewer, c.Label, c.Action == "record", sum[:], c.Days).Scan(&id)
	if err != nil {
		return "", err
	}
	if c.Action == "messages" {
		_, err = tx.Exec(ctx, `INSERT INTO safety_share_messages SELECT $1,unnest($2::text[])`, id, c.Messages)
	} else {
		// Freeze membership without duplicating retained text or disclosing future activity.
		_, err = tx.Exec(ctx, `WITH flags AS (
 INSERT INTO safety_share_flags SELECT $1,id FROM chatter_flags
 WHERE channel_id=$2 AND user_id=$3 AND withdrawn_at IS NULL AND expires_at>now())
 INSERT INTO safety_share_messages SELECT $1,id FROM safety_messages m
 WHERE channel_id=$2 AND user_id=$3 AND `+visible+`
 ORDER BY sent_at DESC,id LIMIT 100`, id, room, viewer)
	}
	return token, err
}

func readShare(db *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Robots-Tag", "noindex, nofollow")
		var req struct {
			Token string `json:"token"`
		}
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if media != "application/json" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 256)).Decode(&req) != nil || !strings.HasPrefix(req.Token, tokenPrefix) {
			w.WriteHeader(404)
			return
		}
		sum := sha256.Sum256([]byte(req.Token))
		var result json.RawMessage
		err := db.QueryRow(r.Context(), `SELECT jsonb_build_object('channel',c.name,'name',u.name,'expires',s.expires_at,
 'messages',e.messages,
 'categories',ARRAY(SELECT DISTINCT f.category FROM safety_share_flags sf JOIN chatter_flags f ON f.id=sf.flag_id
 WHERE sf.share_id=s.id AND s.record AND f.channel_id=s.channel_id AND f.user_id=s.user_id
 AND f.withdrawn_at IS NULL AND f.expires_at>now() ORDER BY f.category))
 FROM safety_shares s JOIN users c ON c.id=s.channel_id JOIN users u ON u.id=s.user_id
 JOIN LATERAL (
 SELECT jsonb_agg(jsonb_build_object('text',m.body,'at',m.sent_at) ORDER BY m.sent_at DESC,m.id) AS messages
 FROM safety_share_messages sm JOIN safety_messages m ON m.id=sm.message_id
 WHERE sm.share_id=s.id AND m.channel_id=s.channel_id AND m.user_id=s.user_id AND `+visible+`
 ) e ON e.messages IS NOT NULL
 WHERE s.token_hash=$1 AND s.expires_at>now()`, sum[:]).Scan(&result)
		if errors.Is(err, pgx.ErrNoRows) {
			w.WriteHeader(404)
			return
		}
		if err != nil {
			w.WriteHeader(500)
			return
		}
		_ = response.WriteJSON(w, 200, result)
	}
}
