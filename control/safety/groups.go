package safety

import (
	"context"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type groupChange struct {
	Action     string    `json:"action"`
	Name       string    `json:"name"`
	Membership uuid.UUID `json:"membership"`
	Target     uuid.UUID `json:"target"`
}

var errGroup = errors.New("check the channel, invitation or group permissions")
var errApproval = errors.New("streaming approval required")

func groupRoutes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) {
	handle := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		actor, err := user(r)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if actor == nil {
			w.WriteHeader(401)
			return
		}
		ctx := r.Context()
		if r.Method == "POST" {
			var c groupChange
			media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if media != "application/json" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&c) != nil {
				w.WriteHeader(400)
				return
			}
			err = pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error { return changeGroup(ctx, tx, actor.ID, c) })
		}
		var groups json.RawMessage
		if err == nil {
			err = db.QueryRow(ctx, groupList, actor.ID).Scan(&groups)
		}
		switch {
		case errors.Is(err, errApproval), errors.Is(err, pgx.ErrNoRows):
			_ = response.WriteJSON(w, 403, map[string]string{"error": errApproval.Error()})
		case errors.Is(err, errGroup):
			_ = response.WriteJSON(w, 400, map[string]string{"error": errGroup.Error()})
		case err != nil:
			w.WriteHeader(500)
		default:
			_ = response.WriteJSON(w, 200, groups)
		}
	})
	mux.Handle("GET /api/safety/groups", handle)
	mux.Handle("POST /api/safety/groups", http.NewCrossOriginProtection().Handler(handle))
}

// One snapshot for approval, invitations and rosters. Pending invitees see
// only the owner, inviter, group name and their own invitation.
const groupList = `SELECT to_jsonb(ARRAY(
 SELECT jsonb_build_object('id',me.id,'name',g.name,'owner',o.name,
 'role',CASE WHEN me.joined_at IS NULL THEN 'invited' WHEN g.owner_id=$1 THEN 'owner'
             WHEN me.is_admin THEN 'admin' ELSE 'member' END,
 'from',i.name,'expires',CASE WHEN me.joined_at IS NULL THEN me.expires_at END,
 'members',ARRAY(
   SELECT jsonb_build_object('id',m.id,'name',u.name,
     'role',CASE WHEN m.joined_at IS NULL THEN 'invited' WHEN m.channel_id=g.owner_id THEN 'owner'
                 WHEN m.is_admin THEN 'admin' ELSE 'member' END)
   FROM safety_memberships m JOIN users u ON u.id=m.channel_id
   WHERE m.group_id=g.id AND m.ended_at IS NULL AND me.joined_at IS NOT NULL
   AND (m.joined_at IS NOT NULL OR ((g.owner_id=$1 OR me.is_admin) AND m.expires_at>now()))
   ORDER BY lower(u.name)))
 FROM safety_memberships me JOIN safety_groups g ON g.id=me.group_id
 JOIN users o ON o.id=g.owner_id LEFT JOIN users i ON i.id=me.invited_by AND me.joined_at IS NULL
 WHERE me.channel_id=$1 AND me.ended_at IS NULL AND (me.joined_at IS NOT NULL OR me.expires_at>now())
 AND (g.partner_id IS NULL OR EXISTS (SELECT FROM safety_memberships p WHERE p.group_id=g.id
    AND p.channel_id=g.partner_id AND p.ended_at IS NULL AND (p.joined_at IS NOT NULL OR p.expires_at>now())))
 ORDER BY me.invited_at))
 FROM users WHERE id=$1 AND role IN ('streamer','admin')`

func changeGroup(ctx context.Context, tx pgx.Tx, actor string, c groupChange) error {
	c.Name = strings.TrimSpace(c.Name)
	if strings.ContainsRune(c.Name, 0) {
		return errGroup
	}
	invite := c.Action == "direct" || c.Action == "invite"
	// Lock participants before the group, in stable order for reciprocal invites.
	rows, err := tx.Query(ctx, `SELECT id FROM users WHERE (id=$1 OR ($2 AND lower(name)=lower($3)))
 AND role IN ('streamer','admin') ORDER BY id FOR NO KEY UPDATE`, actor, invite, c.Name)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	var peer string
	var approved bool
	for _, id := range ids {
		if id == actor {
			approved = true
		} else {
			peer = id
		}
	}
	if !approved {
		return errApproval
	}
	if invite && peer == "" {
		return errGroup
	}

	var group string
	if c.Action == "create" || c.Action == "direct" {
		if c.Action == "create" && (c.Name == "" || utf8.RuneCountInString(c.Name) > 60) {
			return errGroup
		}
		if c.Action == "direct" {
			var exists bool
			err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT FROM safety_groups g JOIN safety_memberships p
    ON p.group_id=g.id AND p.channel_id=g.partner_id WHERE (g.owner_id,g.partner_id) IN (($1::uuid,$2::uuid),($2,$1))
    AND p.ended_at IS NULL AND (p.joined_at IS NOT NULL OR p.expires_at>clock_timestamp()))`, actor, peer).Scan(&exists)
			if err != nil {
				return err
			}
			if exists {
				return errGroup
			}
		}
		err = tx.QueryRow(ctx, `INSERT INTO safety_groups(owner_id,name,partner_id)
   VALUES($1,CASE WHEN $3='' THEN $2::text END,NULLIF($3,'')::uuid) RETURNING id`, actor, c.Name, peer).Scan(&group)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO safety_memberships(group_id,channel_id,joined_at) VALUES($1,$2,clock_timestamp())`, group, actor)
		if err != nil || !invite {
			return err
		}
		return inviteMember(ctx, tx, group, actor, peer)
	}

	// Re-read membership after acquiring the group lock. Never use the result
	// of a permission check that may have waited behind a revocation.
	var owner, direct bool
	err = tx.QueryRow(ctx, `SELECT g.id,g.owner_id=$1,g.partner_id IS NOT NULL
 FROM safety_groups g JOIN safety_memberships m ON m.group_id=g.id
 WHERE m.id=$2 AND m.channel_id=$1 FOR UPDATE OF g`, actor, c.Membership).Scan(&group, &owner, &direct)
	if errors.Is(err, pgx.ErrNoRows) {
		return errGroup
	}
	if err != nil {
		return err
	}
	var joined, admin bool
	err = tx.QueryRow(ctx, `SELECT joined_at IS NOT NULL,is_admin FROM safety_memberships
 WHERE id=$1 AND ended_at IS NULL AND (joined_at IS NOT NULL OR expires_at>clock_timestamp())`, c.Membership).Scan(&joined, &admin)
	if errors.Is(err, pgx.ErrNoRows) {
		return errGroup
	}
	if err != nil {
		return err
	}
	if !joined {
		switch c.Action {
		case "accept":
			tag, err := tx.Exec(ctx, `UPDATE safety_memberships SET joined_at=clock_timestamp()
 WHERE id=$1 AND expires_at>clock_timestamp()`, c.Membership)
			if err == nil && tag.RowsAffected() == 0 {
				return errGroup
			}
			return err
		case "decline":
			return endMember(ctx, tx, group, actor, actor, c.Action, direct)
		default:
			return errGroup
		}
	}
	if c.Action == "leave" {
		return endMember(ctx, tx, group, actor, actor, c.Action, direct || owner)
	}
	if !owner && !admin {
		return errGroup
	}
	if c.Action == "invite" && !direct {
		return inviteMember(ctx, tx, group, actor, peer)
	}
	if direct && c.Action != "revoke" {
		return errGroup
	}
	var active, privileged bool
	err = tx.QueryRow(ctx, `SELECT channel_id,joined_at IS NOT NULL,is_admin FROM safety_memberships
 WHERE id=$1 AND group_id=$2 AND channel_id<>$3 AND ended_at IS NULL
 AND (joined_at IS NOT NULL OR expires_at>clock_timestamp())
 AND channel_id<>(SELECT owner_id FROM safety_groups WHERE id=$2)`, c.Target, group, actor).Scan(&peer, &active, &privileged)
	if errors.Is(err, pgx.ErrNoRows) {
		return errGroup
	}
	if err != nil {
		return err
	}
	if privileged && !owner {
		return errGroup
	}
	switch c.Action {
	case "grant", "demote":
		grant := c.Action == "grant"
		if !owner || !active || privileged == grant {
			return errGroup
		}
		_, err = tx.Exec(ctx, `WITH changed AS (UPDATE safety_memberships SET is_admin=$2 WHERE id=$1 RETURNING id)
    INSERT INTO safety_admin_changes(membership_id,granted) SELECT id,$2 FROM changed`, c.Target, grant)
		if err != nil || grant {
			return err
		}
		return revokePending(ctx, tx, group, actor, peer)
	case "remove":
		if !active {
			return errGroup
		}
	case "revoke":
		// If acceptance won the lock, revoke that same period, never a rejoin.
	default:
		return errGroup
	}
	return endMember(ctx, tx, group, actor, peer, c.Action, direct)
}

func inviteMember(ctx context.Context, tx pgx.Tx, group, actor, peer string) error {
	_, err := tx.Exec(ctx, `UPDATE safety_memberships SET ended_at=expires_at,reason='expired'
 WHERE group_id=$1 AND channel_id=$2 AND ended_at IS NULL AND joined_at IS NULL AND expires_at<=clock_timestamp()`, group, peer)
	if err != nil {
		return err
	}
	tag, err := tx.Exec(ctx, `INSERT INTO safety_memberships(group_id,channel_id,invited_by) VALUES($1,$2,$3)
 ON CONFLICT DO NOTHING`, group, peer, actor)
	if err == nil && tag.RowsAffected() != 1 {
		return errGroup
	}
	return err
}

func endMember(ctx context.Context, tx pgx.Tx, group, actor, peer, reason string, all bool) error {
	_, err := tx.Exec(ctx, `UPDATE safety_memberships SET ended_at=clock_timestamp(),ended_by=$2,reason=$3
 WHERE group_id=$1 AND ended_at IS NULL AND ($4 OR channel_id=$5)`, group, actor, reason, all, peer)
	if err != nil || all {
		return err
	}
	return revokePending(ctx, tx, group, actor, peer)
}

func revokePending(ctx context.Context, tx pgx.Tx, group, actor, peer string) error {
	_, err := tx.Exec(ctx, `UPDATE safety_memberships SET ended_at=clock_timestamp(),ended_by=$2,reason='revoked'
 WHERE group_id=$1 AND invited_by=$3 AND ended_at IS NULL AND joined_at IS NULL`, group, actor, peer)
	return err
}
