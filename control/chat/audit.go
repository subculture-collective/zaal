package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

const (
	// auditAge and auditBytes bound the audit log; the oldest entries go first.
	auditAge   = 365 * 24 * time.Hour
	auditBytes = 1 << 30
	// AuditPage is how many entries of the audit log one call returns.
	AuditPage = 100
	// The audit log's subjects: an action against a user, or on a whole channel.
	auditUserSubject    = auditSubject + "user."
	auditChannelSubject = auditSubject + "channel"
)

// Action is a moderator action as the audit log keeps it: who did what, and
// when (AtMS).
type Action struct {
	BanRevision   uint64 `json:"ban_revision,omitempty"`
	Note          string `json:"note,omitempty"`
	Phrase        string `json:"phrase,omitempty"`
	WindowSeconds int    `json:"window_seconds,omitempty"`
	Affected      int    `json:"affected,omitempty"`
	Users         int    `json:"users,omitempty"`
	// TermsAdded is how many terms a "screening" action added, never the terms themselves.
	// Entries from before it was counted have none.
	TermsAdded *int `json:"terms_added,omitempty"`
	Event
	// Changes are the settings a "channel_info" action changed.
	Changes     []Change `json:"changes,omitempty"`
	RuleID      string   `json:"rule_id,omitempty"`
	ModeratorID string   `json:"moderator_id"`
	// Moderator is the moderator's display name at the time.
	Moderator string `json:"moderator"`
	// User is the display name of UserID, if the service had a message of theirs.
	User string `json:"user,omitempty"`
	// Seq is the entry's place in the log.
	Seq uint64 `json:"seq,omitempty"`
}

// Change is one setting's value before and after.
type Change struct {
	Field string `json:"field"`
	Old   string `json:"old"`
	New   string `json:"new"`
}

// UserHistory is what moderators see of one user.
type UserHistory struct {
	UserID string `json:"user_id"`
	// Messages are the user's latest, in any channel, newest first. Deleted
	// messages are not among them.
	Messages []Message `json:"messages"`
	// Actions are the latest moderator actions against the user, newest first.
	Actions []Action `json:"actions"`
}

// AuditLog is a page of the audit log.
type AuditLog struct {
	// Actions are newest first.
	Actions []Action `json:"actions"`
	// Before is the Seq to ask for the next, older page; 0 if there is none.
	Before uint64 `json:"before,omitempty"`
}

// AuditWriter lets controld record moderation actions in chatd's audit stream.
func AuditWriter(js jetstream.JetStream) func(context.Context, Action) error {
	return func(ctx context.Context, a Action) error { return writeAudit(ctx, js, a) }
}

// record adds a moderator action to the audit log.
func (s *Service) record(ctx context.Context, done Action) error {
	s.watchAction(ctx, done)
	return writeAudit(ctx, s.js, done)
}

// writeAudit lets controld record channel team changes in the same log as chatd.
func writeAudit(ctx context.Context, js jetstream.JetStream, done Action) error {
	subject := auditChannelSubject
	if done.UserID != "" {
		subject = auditUserSubject + done.UserID
	}
	data, err := json.Marshal(done)
	if err != nil {
		return err
	}
	if _, err := js.Publish(ctx, subject, data); err != nil {
		return fmt.Errorf("audit log: %w", err)
	}
	return nil
}

// userName returns the display name on the user's latest message, or "" if
// the service has none.
func (s *Service) userName(ctx context.Context, userID string) string {
	raw, err := s.users.GetLastMsgForSubject(ctx, userSubject+userID)
	if err != nil {
		return ""
	}
	var msg Message
	if json.Unmarshal(raw.Data, &msg) != nil {
		return ""
	}
	return msg.User
}

// userHistory returns a user's latest messages and the actions against them.
func (s *Service) userHistory(ctx context.Context, by caller, userID string) (UserHistory, error) {
	if !by.moderator() {
		return UserHistory{}, &refusal{codeForbidden, "only moderators can do that"}
	}
	if !userIDPattern.MatchString(userID) {
		return UserHistory{}, &refusal{codeBadRequest, "invalid user id"}
	}
	history := UserHistory{UserID: userID, Messages: []Message{}, Actions: []Action{}}
	logged, err := read(ctx, s.users, userSubject+userID)
	if err != nil {
		return UserHistory{}, err
	}
	for _, raw := range slices.Backward(logged) {
		var msg Message
		if err := json.Unmarshal(raw.Data(), &msg); err != nil {
			return UserHistory{}, fmt.Errorf("decode messages of %s: %w", userID, err)
		}
		if by.roomGrant != "" && msg.Channel != by.roomGrant {
			continue
		}
		history.Messages = append(history.Messages, msg)
	}
	actions, err := read(ctx, s.audit, auditUserSubject+userID)
	if err != nil {
		return UserHistory{}, err
	}
	for _, raw := range slices.Backward(actions) {
		if len(history.Actions) == UserHistorySize {
			break
		}
		action, err := decodeAction(raw)
		if err != nil {
			return UserHistory{}, err
		}
		if action.Type == "note" && (by.id == action.UserID || by.roomGrant == "") {
			continue
		}
		if by.roomGrant != "" && action.Channel != by.roomGrant {
			continue
		}
		history.Actions = append(history.Actions, action)
	}
	return history, nil
}

// auditLog returns the page of the audit log before the entry with this Seq,
// or the latest page if it is 0. Only admins may read the whole log; a streamer reads
// their own channel's part of it with channelActivity (chat:activity).
func (s *Service) auditLog(ctx context.Context, by caller, before uint64) (AuditLog, error) {
	if !by.admin() {
		return AuditLog{}, &refusal{codeForbidden, "only admins can do that"}
	}
	actions, next, err := s.auditWindow(ctx, by, before)
	if err != nil {
		return AuditLog{}, err
	}
	return AuditLog{Actions: actions, Before: next}, nil
}

// activityKinds are the entries a streamer reads of their own channel, and the filter each
// falls under. It lists what is shown, so a new kind of entry stays with admins until someone
// adds it here. Left out: viewers' reports, which go to platform moderators; "log", a screening
// rule that only noted a match; and "automation", which is what an automation posted.
var activityKinds = map[string]string{
	"channel_info": "channel",

	"delete": "moderation", "timeout": "moderation", "ban": "moderation", "unban": "moderation",
	"warn": "moderation", "ack": "moderation", "note": "moderation", "appeal": "moderation",
	"slow": "moderation", "links": "moderation", "followers": "moderation", "emoteonly": "moderation",
	"delay": "moderation", "clear": "moderation", "approve": "moderation", "reject": "moderation",
	"hold": "moderation", "nuke": "moderation", "raidmode": "moderation", "screening": "moderation",

	"grant": "roles", "remove": "roles", "vip": "roles", "unvip": "roles",
	"deck_grant": "roles", "deck_remove": "roles",

	"poll": "points", "points_grant": "points", "points_remove": "points", "points_reset": "points",

	"giveaway": "giveaways", "giveawayReroll": "giveaways",

	// Under no filter of their own: they show among everything.
	"mix": "other", "removeSuggestion": "other", "clip_reject": "other", "clip_skip": "other",
	"deck_approve": "other", "deck_reject": "other", "deck_question_approve": "other",
	"deck_question_show": "other", "deck_question_hide": "other", "deck_question_answered": "other",
	"deck_ai_grant": "other", "deck_ai_revoke": "other", "deck_ai_budget": "other",
}

const (
	// activityEnough ends a read of a channel's activity once it has this many entries, and
	// activityWindows ends it after this many windows of the log, however few it has. The log
	// is shared by every channel, so a quiet one is found a stretch at a time.
	activityEnough  = 25
	activityWindows = 10
)

// channelActivity returns entries of one channel's part of the audit log, newest first, of one
// kind if kind is not empty. The channel's own streamer may read it, and an admin. Before works
// as for auditLog, and a page with few entries or none can still have older ones.
func (s *Service) channelActivity(ctx context.Context, by caller, channel, kind string, before uint64) (AuditLog, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return AuditLog{}, err
	}
	if kind != "" && !slices.Contains([]string{"channel", "moderation", "roles", "points", "giveaways"}, kind) {
		return AuditLog{}, &refusal{codeBadRequest, "unknown filter"}
	}
	if err := s.readsActivity(ctx, by, stream); err != nil {
		return AuditLog{}, err
	}
	page := AuditLog{Actions: []Action{}}
	for range activityWindows {
		actions, next, err := s.auditWindow(ctx, by, before)
		if err != nil {
			return AuditLog{}, err
		}
		for _, a := range actions {
			if k := activityKinds[a.Type]; a.Channel == channel && k != "" && (kind == "" || kind == k) {
				page.Actions = append(page.Actions, a)
			}
		}
		page.Before, before = next, next
		if next == 0 || len(page.Actions) >= activityEnough {
			break
		}
	}
	return page, nil
}

// readsActivity refuses everyone but the stream's own streamer and admins, who may read its
// part of the audit log.
func (s *Service) readsActivity(ctx context.Context, by caller, stream string) error {
	if by.admin() {
		return nil
	}
	owner := ownerOf(stream)
	if s.control == nil || owner == "" || stream != owner+".hang" || by.id == "" {
		return &refusal{codeForbidden, "channel owner required"}
	}
	// controld lists moderators only for the channel's owner, and checks on every call, so
	// this does not trust the name or role the connection was made with.
	_, err := s.control.moderators(ctx, owner, by.id, "list", "")
	return err
}

// auditWindow returns the AuditPage entries before the one with this Seq, or the latest ones
// if it is 0, newest first, without notes about the caller. next is the Seq to ask for the
// older ones, or 0 if there are none.
func (s *Service) auditWindow(ctx context.Context, by caller, before uint64) (actions []Action, next uint64, err error) {
	actions = []Action{}
	info, err := s.audit.Info(ctx)
	if err != nil {
		return nil, 0, fmt.Errorf("read audit log: %w", err)
	}
	// Nothing is removed from the log but its oldest entries, so its sequence
	// numbers have no gaps from FirstSeq to LastSeq.
	first, end := info.State.FirstSeq, info.State.LastSeq+1
	if before > 0 && before < end {
		end = before
	}
	if info.State.Msgs == 0 || end <= first {
		return actions, 0, nil
	}
	start := first
	if end-first > AuditPage {
		start = end - AuditPage
	}
	logged, err := consume(ctx, s.audit, jetstream.ConsumerConfig{
		FilterSubject: auditSubject + ">",
		DeliverPolicy: jetstream.DeliverByStartSequencePolicy,
		OptStartSeq:   start,
	}, int(end-start))
	if err != nil {
		return nil, 0, err
	}
	for _, raw := range slices.Backward(logged) {
		action, err := decodeAction(raw)
		if err != nil {
			return nil, 0, err
		}
		if action.Seq < end && !(action.Type == "note" && by.id == action.UserID) {
			actions = append(actions, action)
		}
	}
	if start > first {
		next = start
	}
	return actions, next, nil
}

func decodeAction(raw jetstream.Msg) (Action, error) {
	var action Action
	if err := json.Unmarshal(raw.Data(), &action); err != nil {
		return Action{}, fmt.Errorf("decode audit log: %w", err)
	}
	meta, err := raw.Metadata()
	if err != nil {
		return Action{}, fmt.Errorf("audit log: %w", err)
	}
	action.Seq = meta.Sequence.Stream
	return action, nil
}

// ReportRecorder keeps reporter identity and evidence out of the chat log.
func ReportRecorder(nc *nats.Conn) func(context.Context, string, string, string, string) error {
	return func(ctx context.Context, broadcast, userID, name, reason string) error {
		js, err := jetstream.New(nc)
		if err != nil {
			return err
		}
		return writeAudit(ctx, js, Action{Event: Event{Type: "report", Channel: channelPrefix + broadcast, UserID: userID, AtMS: time.Now().UnixMilli()}, Moderator: "Viewer", User: name, Note: reason})
	}
}

// recordForCard scopes even platform moderators to the room on the card.
func (s *Service) recordForCard(ctx context.Context, from caller, channel, userID string) ([]Action, error) {
	if !from.moderator() {
		return nil, &refusal{codeForbidden, "only moderators can do that"}
	}
	if _, err := streamFor(channel); err != nil {
		return nil, err
	}
	from.roomGrant = channel
	history, err := s.userHistory(ctx, from, userID)
	return history.Actions, err
}
