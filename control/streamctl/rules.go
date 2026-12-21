package streamctl

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nats-io/nats.go"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/events"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type rule struct {
	ID        int64  `json:"id"`
	Trigger   string `json:"trigger"`
	Threshold int    `json:"threshold"`
	Enabled   bool   `json:"enabled"`
	command
}

func (r rule) valid() bool {
	switch r.Trigger {
	case "raid.in", "chat.minute":
		if r.Threshold < 1 || r.Threshold > 2147483647 {
			return false
		}
	case "follow", "goal.reached", "deck.now_playing", "live":
		if r.Threshold != 0 {
			return false
		}
	default:
		return false
	}
	switch r.Action {
	case "show", "hide":
		return r.Value == "names" || r.Value == "alerts" || r.Value == "ticker" || r.Value == "scenes"
	case "scene":
		return r.Value == "live" || r.Value == "brb" || r.Value == "starting" || r.Value == "ending"
	case "play":
		return r.Value != "" && !strings.ContainsAny(r.Value, "/:")
	case "remove":
		return r.Value == ""
	}
	return false
}

func (h Handler) rules(w http.ResponseWriter, r *http.Request) {
	u, owner, ok := h.authorize(w, r)
	if !ok {
		return
	}
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	if u.ID != owner {
		fail(403, "Only the owner can manage rules.")
		return
	}
	ctx := r.Context()
	if r.Method == "GET" {
		rows, err := h.DB.Query(ctx, "SELECT id,trigger,threshold,enabled,action,value FROM streamctl_rules WHERE channel_id=$1 ORDER BY id", owner)
		if err == nil {
			rules, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (rule, error) {
				var v rule
				err := row.Scan(&v.ID, &v.Trigger, &v.Threshold, &v.Enabled, &v.Action, &v.Value)
				return v, err
			})
			if err == nil {
				_ = response.WriteJSON(w, 200, rules)
				return
			}
		}
		fail(500, "Could not list rules.")
		return
	}
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	dec.DisallowUnknownFields()
	if r.Method == "PUT" {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		var update struct {
			Enabled *bool `json:"enabled"`
		}
		if err != nil || dec.Decode(&update) != nil || update.Enabled == nil || dec.Decode(&struct{}{}) != io.EOF {
			fail(400, "Choose a rule and set enabled.")
			return
		}
		result, err := h.DB.Exec(ctx, "UPDATE streamctl_rules SET enabled=$3 WHERE channel_id=$1 AND id=$2", owner, id, *update.Enabled)
		if err != nil {
			fail(500, "Could not change rule.")
			return
		}
		if result.RowsAffected() == 0 {
			fail(404, "Rule not found.")
			return
		}
		w.WriteHeader(204)
		return
	}
	v := rule{Enabled: true}
	if dec.Decode(&v) != nil || dec.Decode(&struct{}{}) != io.EOF || !v.valid() {
		fail(400, "Check trigger, threshold and command.")
		return
	}
	err := h.DB.QueryRow(ctx, `INSERT INTO streamctl_rules(channel_id,trigger,threshold,enabled,action,value)
 VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, owner, v.Trigger, v.Threshold, v.Enabled, v.Action, v.Value).Scan(&v.ID)
	if err != nil {
		fail(500, "Could not save rule.")
		return
	}
	_ = response.WriteJSON(w, 201, v)
}

// Subscribe uses channel event IDs, and counts admitted chat before the
// sampled fan-out. Each replica counts its own copy of the live feed.
// A subscription's callback runs serially, so the map needs no lock.
func (h Handler) Subscribe(ctx context.Context, nc *nats.Conn) error {
	_, err := nc.Subscribe("events.*", func(m *nats.Msg) {
		var e events.Event
		owner := strings.TrimPrefix(m.Subject, "events.")
		if uuid.Validate(owner) != nil || json.Unmarshal(m.Data, &e) != nil || e.ID == "" || e.Test {
			return
		}
		level := 0
		switch e.Type {
		case "raid.in":
			var raid events.Raid
			if json.Unmarshal([]byte(e.Value), &raid) != nil {
				return
			}
			level = raid.Viewers
		case "goal.reached", "follow", "live", "deck.now_playing":
		default:
			return
		}
		h.trigger(ctx, owner, "", e.Type, e.ID, level)
	})
	if err != nil {
		return err
	}
	var minute int64
	var seen map[string]map[string]bool
	_, err = nc.Subscribe("chatreplay.*.hang.*", func(m *nats.Msg) {
		var msg chat.Message
		if json.Unmarshal(m.Data, &msg) != nil || msg.Pending || msg.RuleID != "" || msg.ID == "" || uuid.Validate(msg.UserID) != nil {
			return
		}
		broadcast := strings.TrimPrefix(msg.Channel, "chat:")
		if !channelname.ValidBroadcast(broadcast) || m.Subject != "chatreplay."+broadcast+"."+msg.ID {
			return
		}
		now := time.Now().Unix() / 60
		if minute != now {
			minute = now
			seen = make(map[string]map[string]bool)
		}
		ids := seen[broadcast]
		if ids == nil {
			ids = map[string]bool{}
			seen[broadcast] = ids
		}
		if ids[msg.ID] {
			return
		}
		ids[msg.ID] = true
		h.trigger(ctx, "", strings.TrimSuffix(broadcast, ".hang"), "chat.minute", strconv.FormatInt(minute, 10), len(ids))
	})
	return err
}

func (h Handler) trigger(ctx context.Context, owner, name, kind, instance string, level int) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if err := h.fire(ctx, owner, name, kind, instance, level); err != nil {
		log.Printf("mix rule %s: %v", kind, err)
	}
}

func (h Handler) fire(ctx context.Context, owner, name, kind, instance string, level int) error {
	tx, err := h.DB.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// Lock rules in ID order. After a concurrent delivery commits, the
	// next statement sees its firing before applying any command.
	rows, err := tx.Query(ctx, `SELECT r.id,r.action,r.value,u.id,lower(u.name)
 FROM streamctl_rules r JOIN users u ON u.id=r.channel_id
 WHERE (u.id=nullif($1,'')::uuid OR lower(u.name)=$2)
 AND u.role IN ('streamer','admin') AND r.enabled AND r.trigger=$3 AND r.threshold<=$4
 AND (r.trigger<>'chat.minute' OR r.threshold=$4)
 ORDER BY r.id FOR UPDATE OF r`, owner, name, kind, level)
	if err != nil {
		return err
	}
	matches, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (rule, error) {
		var r rule
		err := row.Scan(&r.ID, &r.Action, &r.Value, &owner, &name)
		return r, err
	})
	if err != nil {
		return err
	}
	if kind == "live" && len(matches) > 0 {
		if err := tx.QueryRow(ctx, "SELECT stream_id FROM point_streams WHERE channel_id=$1", owner).Scan(&instance); err != nil {
			return err
		}
	}
	var actions []string
	for _, r := range matches {
		var fired bool
		if err := tx.QueryRow(ctx, "SELECT EXISTS(SELECT FROM streamctl_rule_firings WHERE rule_id=$1 AND instance=$2)", r.ID, instance).Scan(&fired); err != nil {
			return err
		}
		if fired {
			continue
		}
		id, reason, err := h.execute(ctx, tx, nil, owner, name, r.command)
		if err != nil {
			return err
		}
		if _, err = tx.Exec(ctx, "INSERT INTO streamctl_rule_firings(rule_id,instance,command_id) VALUES($1,$2,$3)", r.ID, instance, id); err != nil {
			return err
		}
		if reason == "" {
			actions = append(actions, r.Action)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	for _, action := range actions {
		h.Publish(owner, "mix.changed", action)
	}
	return nil
}
