// Package safety records selected chat messages and moderator follow-up.
package safety

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var conditions = []string{"watching", "new", "first", "held", "reported"}

type event struct {
	Warning                                      uuid.UUID
	Actor                                        string
	Channel, UserID, ID, Text, Action, Moderator string
	Held                                         bool
	AtMS                                         int64
}

// Internal receives only chatd events. The public API cannot supply a
// message, actor, account age or report status.
func Internal(db *pgxpool.Pool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var e event
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&e); err != nil || e.Channel == "" || (e.UserID == "" && e.Action != "check-ban") || e.AtMS <= 0 {
			w.WriteHeader(400)
			return
		}
		if e.Action == "check-ban" || e.Action == "confirm-ban" {
			warningBan(w, r, db, e)
			return
		}
		if err := record(r.Context(), db, e); err != nil {
			log.Printf("watch log: %v", err)
			w.WriteHeader(500)
			return
		}
		w.WriteHeader(204)
	}
}

func record(ctx context.Context, db *pgxpool.Pool, e event) error {
	at := time.UnixMilli(e.AtMS)
	if e.Action == "arrival" {
		// Never keep general presence history. Only update an existing delivery.
		_, err := db.Exec(ctx, `UPDATE safety_deliveries d SET arrived_at=$3
 FROM safety_active_deliveries a JOIN users c ON c.id=a.recipient
 WHERE d.id=a.id AND lower(c.name)=$1 AND a.user_id=$2 AND a.shared_at<=$3
 AND (d.arrived_at IS NULL OR d.arrived_at<$3)`, e.Channel, e.UserID, at)
		return err
	}
	if e.Action != "" {
		// A message action follows that exact message. An account action
		// follows the latest matching message from that viewer in the room.
		_, err := db.Exec(ctx, `INSERT INTO safety_actions(message_id,acted_at,moderator,action)
 SELECT m.id,$4,$5,$6 FROM safety_messages m JOIN users c ON c.id=m.channel_id
 WHERE lower(c.name)=$1 AND m.user_id=$2 AND ($3='' OR m.id=$3) AND m.sent_at<=$4
 ORDER BY m.sent_at DESC LIMIT 1`, e.Channel, e.UserID, e.ID, at, e.Moderator, e.Action)
		return err
	}
	// A client may skip history. Fill only missing arrivals on existing
	// deliveries, independently of the room's watch-log settings.
	// A unique insert chooses just one first message across chatd replicas.
	_, err := db.Exec(ctx, `WITH room AS (
 SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin')
 ), first_arrival AS (
 UPDATE safety_deliveries d SET arrived_at=$4
 FROM safety_active_deliveries a JOIN room c ON c.id=a.recipient
 WHERE d.id=a.id AND d.arrived_at IS NULL AND a.user_id=$2 AND a.shared_at<=$4
 ), first_send AS (
 INSERT INTO safety_seen SELECT id,$2::uuid FROM room ON CONFLICT DO NOTHING RETURNING user_id
 ), matches AS (
 SELECT c.id AS channel_id,ARRAY_REMOVE(ARRAY[
 CASE WHEN 'watching'=ANY(enabled) AND EXISTS(SELECT FROM safety_watching WHERE channel_id=c.id AND user_id=u.id) THEN 'watching' END,
 CASE WHEN 'new'=ANY(enabled) AND u.created_at>$4::timestamptz-interval '24 hours' THEN 'new' END,
 CASE WHEN 'first'=ANY(enabled) AND EXISTS(SELECT FROM first_send) THEN 'first' END,
 CASE WHEN 'held'=ANY(enabled) AND $6 THEN 'held' END,
 CASE WHEN 'reported'=ANY(enabled) AND EXISTS(
 SELECT FROM reports WHERE status='open' AND target_type IN ('chat_user','chat_message')
 AND chat->>'channel'=$1||'.hang' AND chat->>'user_id'=u.id::text) THEN 'reported' END
 ],NULL) AS reasons
 FROM room c JOIN users u ON u.id=$2 LEFT JOIN safety_settings s ON s.channel_id=c.id
 CROSS JOIN LATERAL (SELECT COALESCE(s.conditions,$7::text[]) AS enabled) settings
 )
 INSERT INTO safety_messages(id,channel_id,user_id,sent_at,body,matched)
 SELECT $3,channel_id,$2,$4,$5,reasons FROM matches WHERE cardinality(reasons)>0
 ON CONFLICT (id) DO NOTHING`, e.Channel, e.UserID, e.ID, at, e.Text, e.Held, conditions)
	return err
}

func Prune(ctx context.Context, db *pgxpool.Pool) error {
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		// A message can support several flags. Move the marker to a surviving
		// flag before dropping ended flags and their evidence associations.
		_, err := tx.Exec(ctx, `UPDATE safety_messages m SET flag_id=(
 SELECT max(f.id) FROM chatter_flag_messages e JOIN chatter_flags f ON e.flag_id=f.id
 WHERE e.message_id=m.id AND COALESCE(f.withdrawn_at,f.expires_at)>now()-interval '720 hours')
 WHERE m.flag_id IN (SELECT id FROM chatter_flags WHERE COALESCE(withdrawn_at,expires_at)<=now()-interval '720 hours');
 DELETE FROM chatter_flags WHERE COALESCE(withdrawn_at,expires_at)<=now()-interval '720 hours';
 DELETE FROM safety_messages WHERE flag_id IS NULL AND sent_at<now()-interval '720 hours';
 DELETE FROM safety_shares s WHERE expires_at<=now()
 OR NOT EXISTS (SELECT FROM safety_share_messages WHERE share_id=s.id)`)
		return err
	})
}
