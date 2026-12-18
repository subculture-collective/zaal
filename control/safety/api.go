package safety

import (
	"context"
	"encoding/json"
	"errors"
	"mime"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type update struct {
	Conditions []string `json:"conditions"`
	Watch      string   `json:"watch"`
	Remove     string   `json:"remove"`
}
type message struct {
	ID      string          `json:"id"`
	Name    string          `json:"name"`
	Text    string          `json:"text"`
	At      time.Time       `json:"at"`
	Matched []string        `json:"matched"`
	Actions json.RawMessage `json:"actions"`
}
type page struct {
	Audiences  json.RawMessage `json:"audiences"`
	Removals   json.RawMessage `json:"removals"`
	Flags      json.RawMessage `json:"flags"`
	Shares     json.RawMessage `json:"shares"`
	Conditions []string        `json:"conditions"`
	Watching   []string        `json:"watching"`
	Messages   []message       `json:"messages"`
}

const warningRoute = "GET /api/channels/{channel}/watch/warnings"

func Routes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) {
	handle := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		ctx := r.Context()
		actor, err := user(r)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if actor == nil {
			w.WriteHeader(401)
			return
		}
		var room string
		err = db.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=lower($1)", r.PathValue("channel")).Scan(&room)
		if errors.Is(err, pgx.ErrNoRows) {
			w.WriteHeader(404)
			return
		}
		if err != nil {
			w.WriteHeader(500)
			return
		}
		allowed, err := auth.CanModerate(ctx, db, actor.ID, room)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		if !allowed {
			w.WriteHeader(403)
			return
		}
		if r.Pattern == warningRoute {
			readWarnings(w, r, db, room)
			return
		}
		if r.Method == "POST" {
			manage(w, r, db, room, actor.ID)
			return
		}
		if r.Method == "PUT" {
			var change update
			media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if media != "application/json" || json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&change) != nil {
				w.WriteHeader(400)
				return
			}
			if err := apply(ctx, db, room, change); err != nil {
				if errors.Is(err, invalid) {
					_ = response.WriteJSON(w, 400, map[string]string{"error": err.Error()})
					return
				}
				w.WriteHeader(500)
				return
			}
		}
		result, err := list(ctx, db, room)
		if err != nil {
			w.WriteHeader(500)
			return
		}
		_ = response.WriteJSON(w, 200, result)
	})
	groupRoutes(mux, db, user)
	admin := adminFlags(db, user)
	mux.Handle("GET /api/safety/misuse", admin)
	mux.Handle("POST /api/safety/misuse", http.NewCrossOriginProtection().Handler(admin))
	mux.Handle(warningRoute, handle)
	mux.Handle("POST /api/safety/read", http.NewCrossOriginProtection().Handler(readShare(db)))
	mux.Handle("POST /api/channels/{channel}/watch", http.NewCrossOriginProtection().Handler(handle))
	mux.Handle("GET /api/channels/{channel}/watch", handle)
	mux.Handle("PUT /api/channels/{channel}/watch", http.NewCrossOriginProtection().Handler(handle))
}

var invalid = errors.New("choose valid conditions or an existing account")

func apply(ctx context.Context, db *pgxpool.Pool, room string, c update) error {
	if c.Conditions != nil {
		if c.Watch != "" || c.Remove != "" || len(c.Conditions) > len(conditions) {
			return invalid
		}
		for _, key := range c.Conditions {
			if !slices.Contains(conditions, key) {
				return invalid
			}
		}
		_, err := db.Exec(ctx, `INSERT INTO safety_settings VALUES($1,$2)
 ON CONFLICT(channel_id) DO UPDATE SET conditions=excluded.conditions`, room, c.Conditions)
		return err
	}
	if (c.Watch == "") == (c.Remove == "") {
		return invalid
	}
	if c.Remove != "" {
		_, err := db.Exec(ctx, `DELETE FROM safety_watching WHERE channel_id=$1 AND user_id=(SELECT id FROM users WHERE lower(name)=lower($2))`, room, c.Remove)
		return err
	}
	tag, err := db.Exec(ctx, `INSERT INTO safety_watching SELECT $1,id FROM users WHERE lower(name)=lower($2)
 ON CONFLICT DO NOTHING`, room, strings.TrimSpace(c.Watch))
	if err == nil && tag.RowsAffected() == 0 {
		return invalid
	}
	return err
}

func list(ctx context.Context, db *pgxpool.Pool, room string) (page, error) {
	out := page{Messages: []message{}}
	err := db.QueryRow(ctx, `SELECT COALESCE((SELECT conditions FROM safety_settings WHERE channel_id=$1),$2::text[]),
 ARRAY(SELECT name FROM safety_watching JOIN users ON user_id=id WHERE channel_id=$1 ORDER BY lower(name))`, room, conditions).Scan(&out.Conditions, &out.Watching)
	if err != nil {
		return out, err
	}
	rows, err := db.Query(ctx, `SELECT m.id,u.name,m.body,m.sent_at,m.matched,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('at',acted_at,'moderator',moderator,'action',action) ORDER BY acted_at)
 FROM safety_actions WHERE message_id=m.id),'[]'::jsonb)
 FROM safety_messages m JOIN users u ON u.id=m.user_id
 WHERE m.channel_id=$1 AND `+visible+`
 ORDER BY m.sent_at DESC,m.id LIMIT 100`, room)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var m message
		if err := rows.Scan(&m.ID, &m.Name, &m.Text, &m.At, &m.Matched, &m.Actions); err != nil {
			return out, err
		}
		out.Messages = append(out.Messages, m)
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	err = db.QueryRow(ctx, `SELECT
 to_jsonb(ARRAY(SELECT jsonb_build_object('source',s.id,'name',g.name,'owner',o.name,
 'members',ARRAY(SELECT jsonb_build_object('id',r.id,'name',u.name)
 FROM safety_current_members r JOIN users u ON u.id=r.channel_id
 WHERE r.group_id=s.group_id AND r.id<>s.id ORDER BY u.name))
 FROM safety_current_members s JOIN safety_groups g ON g.id=s.group_id JOIN users o ON o.id=g.owner_id
 WHERE s.channel_id=$1 ORDER BY s.joined_at)),
 to_jsonb(ARRAY(SELECT jsonb_build_object('id',f.id,'name',u.name,'category',f.category,'reason',f.removal_reason)
 FROM chatter_flags f JOIN users u ON u.id=f.user_id WHERE f.channel_id=$1 AND f.removal_reason IS NOT NULL
 AND f.withdrawn_at>now()-interval '720 hours' ORDER BY f.withdrawn_at DESC)),
 to_jsonb(ARRAY(SELECT jsonb_build_object('created',f.created_at,
 'publications',ARRAY(SELECT jsonb_build_object('id',p.id,'source',p.source_id,'explanation',p.explanation,
 'members',ARRAY(SELECT r.name FROM safety_active_deliveries d JOIN users r ON r.id=d.recipient WHERE d.publication_id=p.id ORDER BY r.name))
 FROM safety_publications p JOIN safety_current_members s ON s.id=p.source_id
 WHERE p.flag_id=f.id AND p.revoked_at IS NULL ORDER BY p.shared_at),
 'id',f.id,'name',u.name,'category',f.category,'context',f.context,'expires',f.expires_at,
 'evidence',ARRAY(SELECT jsonb_build_object('id',m.id,'at',m.sent_at,'text',m.body)
 FROM chatter_flag_messages e JOIN safety_messages m ON m.id=e.message_id WHERE e.flag_id=f.id ORDER BY m.sent_at,m.id))
 FROM chatter_flags f JOIN users u ON u.id=f.user_id
 WHERE f.channel_id=$1 AND withdrawn_at IS NULL AND expires_at>now() ORDER BY f.id DESC)),
 to_jsonb(ARRAY(SELECT jsonb_build_object('id',s.id,'name',u.name,'label',s.label,'record',s.record,'expires',s.expires_at)
 FROM safety_shares s JOIN users u ON u.id=s.user_id WHERE s.channel_id=$1 AND expires_at>now() ORDER BY s.id DESC))`, room).Scan(&out.Audiences, &out.Removals, &out.Flags, &out.Shares)
	return out, err
}
