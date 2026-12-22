package chat

import (
	"context"
	"encoding/json"
	"errors"
	"iter"
	"strings"
	"time"
	"unicode"

	"github.com/nats-io/nats.go/jetstream"
)

type screeningRules struct {
	RaidThreshold int          `json:"raid_threshold"`
	RaidSeconds   int          `json:"raid_seconds"`
	Rate          spamLimit    `json:"rate"`
	Mentions      spamLimit    `json:"mentions"`
	Repeats       spamLimit    `json:"repeats"`
	Terms         []string     `json:"terms"`
	Permitted     []string     `json:"permitted"`
	Blocked       string       `json:"blocked"`
	Links         string       `json:"links"`
	Capitals      string       `json:"capitals"`
	Verified      verifiedRule `json:"verified"`
}

func (s *Service) rules(ctx context.Context, stream string) (screeningRules, error) {
	var rules screeningRules
	entry, err := s.state.Get(ctx, "screening."+stream)
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return rules, nil
	}
	if err != nil {
		return rules, err
	}
	err = json.Unmarshal(entry.Value(), &rules)
	return rules, err
}

func (s *Service) screening(ctx context.Context, channel string, from caller, rules *screeningRules, at time.Time) (screeningRules, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return screeningRules{}, err
	}
	if from.id == "" || from.role != "streamer" || ownerOf(stream) != strings.ToLower(from.name) {
		return screeningRules{}, &refusal{codeForbidden, "only the channel owner can manage screening"}
	}
	if rules == nil {
		return s.rules(ctx, stream)
	}
	if rules.RaidThreshold < 0 || rules.RaidThreshold > 10000 || rules.RaidSeconds < 0 || rules.RaidSeconds > 86400 {
		return screeningRules{}, &refusal{codeBadRequest, "invalid raid threshold or duration"}
	}
	if !rules.Rate.valid() || !rules.Repeats.valid() || !rules.Mentions.valid() {
		return screeningRules{}, &refusal{codeBadRequest, "set a limit from 1 to 100 and choose an action"}
	}
	for _, action := range []string{rules.Blocked, rules.Links, rules.Capitals} {
		switch action {
		case "", "log", "hold", "delete", "timeout":
		default:
			return screeningRules{}, &refusal{codeBadRequest, "invalid screening action"}
		}
	}
	if !rules.Verified.valid() {
		return screeningRules{}, &refusal{codeBadRequest, "choose who must confirm their email address, and an age of 1 to 90 days for new accounts"}
	}
	if len(rules.Terms) > 50 {
		return screeningRules{}, &refusal{codeBadRequest, "use at most 50 terms"}
	}
	for _, term := range rules.Terms {
		if len(term) > 128 {
			return screeningRules{}, &refusal{codeBadRequest, "use at most 128 bytes per term"}
		}
	}
	if len(rules.Permitted) > 500 {
		return screeningRules{}, &refusal{codeBadRequest, "use at most 500 permitted terms"}
	}
	// Shorter than blocked terms, so both full lists fit in one request.
	for _, term := range rules.Permitted {
		if len(term) > 100 {
			return screeningRules{}, &refusal{codeBadRequest, "use at most 100 bytes per permitted term"}
		}
	}
	for _, list := range [][]string{rules.Terms, rules.Permitted} {
		if _, err := newBlocklist(list); err != nil {
			return screeningRules{}, &refusal{codeBadRequest, "each term needs a letter or digit"}
		}
	}
	old, err := s.rules(ctx, stream)
	if err != nil {
		return screeningRules{}, err
	}
	added := termsAdded(old.Terms, rules.Terms) + termsAdded(old.Permitted, rules.Permitted)
	data, err := json.Marshal(rules)
	if err != nil {
		return screeningRules{}, err
	}
	if _, err = s.state.Put(ctx, "screening."+stream, data); err != nil {
		return screeningRules{}, err
	}
	return *rules, s.record(ctx, Action{Event: Event{Type: "screening", Channel: channel, AtMS: at.UnixMilli()}, ModeratorID: from.id, Moderator: from.name, TermsAdded: &added})
}

type screenTest struct {
	Action string   `json:"action"` // Empty when the message would pass.
	Rule   string   `json:"rule"`
	Logged []string `json:"logged"`
}

// testScreening reports what the saved rules would do to a viewer's message,
// without sending, recording or counting it. The rate and repeat limits depend
// on what a viewer sent before, so they are left out.
func (s *Service) testScreening(ctx context.Context, channel string, from caller, text string) (screenTest, error) {
	rules, err := s.screening(ctx, channel, from, nil, time.Time{})
	if err != nil {
		return screenTest{}, err
	}
	if text, err = cleanText(text); err != nil {
		return screenTest{}, err
	}
	rules.Rate, rules.Repeats = spamLimit{}, spamLimit{}
	var m matches
	// The same order a sent message meets them in.
	s.spam.match(rules, Message{Text: text}, &m)
	rules.match(text, &m)
	return screenTest{m.action, m.reason, m.logged}, nil
}

// Track each log-only match independently of the first enforcing rule.
type matches struct {
	action, reason string
	logged         []string
}

func (m *matches) add(action, reason string) {
	if action == "log" {
		m.logged = append(m.logged, reason)
	} else if m.action == "" {
		m.action, m.reason = action, reason
	}
}

// matchesOutside reports a blocked term that no permitted term covers. A
// permitted term excuses only the words it spans, so adding one to a message
// does not let other blocked terms through.
func (b blocklist) matchesOutside(text string, permitted blocklist) bool {
	folded := fold(text)
	// reach[i] is the furthest end of a permitted match starting at or before i.
	reach := make([]int, len(folded))
	for _, term := range permitted {
		for i := range occurrences(folded, term) {
			reach[i] = max(reach[i], i+len(term))
		}
	}
	for i := 1; i < len(reach); i++ {
		reach[i] = max(reach[i], reach[i-1])
	}
	for _, term := range b {
		for i := range occurrences(folded, term) {
			if reach[i] < i+len(term) {
				return true
			}
		}
	}
	return false
}

// occurrences yields where term starts in text, overlaps included: folded
// terms share the space between two words.
func occurrences(text, term string) iter.Seq[int] {
	return func(yield func(int) bool) {
		for from := 0; ; {
			i := strings.Index(text[from:], term)
			if i < 0 || !yield(from+i) {
				return
			}
			from += i + 1
		}
	}
}

// Count only cased letters so punctuation cannot dilute shouting.
func (r screeningRules) match(text string, m *matches) {
	if r.Blocked != "" {
		terms, _ := newBlocklist(r.Terms) // validated on write
		// The permitted list is only folded for a message that needs it.
		if terms.matches(text) {
			permitted, _ := newBlocklist(r.Permitted)
			if terms.matchesOutside(text, permitted) {
				m.add(r.Blocked, "blocked term")
			}
		}
	}
	if r.Links != "" && hasLink(text) {
		m.add(r.Links, reasonLink)
	}
	if r.Capitals != "" {
		upper, total := 0, 0
		for _, c := range text {
			if unicode.IsUpper(c) {
				upper++
				total++
			} else if unicode.IsLower(c) {
				total++
			}
		}
		if total >= 10 && upper*5 >= total*4 {
			m.add(r.Capitals, "capitals")
		}
	}

}

// A screened message has no history copies to erase. Publish the usual
// deletion marker or apply the same restriction as a moderator time-out.
func (s *Service) enforce(ctx context.Context, stream string, msg Message, action, reason string) error {
	done := Action{RuleID: reason, Event: Event{Type: action, Channel: msg.Channel, AtMS: msg.ReceivedAtMS, UserID: msg.UserID}, Moderator: "Channel rules", User: msg.User}
	if action == "delete" {
		done.ID = msg.ID
		data, err := json.Marshal(done.Event)
		if err != nil {
			return err
		}
		if _, err = s.js.Publish(ctx, deletedSubject+stream, data); err != nil {
			return err
		}
		if err = s.publish(stream, &done.Event); err != nil {
			return err
		}
	} else {
		args := moderation{Channel: msg.Channel, UserID: msg.UserID, Seconds: 600}
		if err := s.restrict(ctx, stream, caller{}, args, time.UnixMilli(msg.ReceivedAtMS), &done); err != nil {
			return err
		}
		done.User = msg.User
	}
	if err := s.record(ctx, done); err != nil {
		return err
	}
	return &refusal{codeScreened, "message blocked by channel rules"}
}

func ruleAction(msg Message, action, reason string) Action {
	return Action{Event: Event{Type: action, Channel: msg.Channel, UserID: msg.UserID, ID: msg.ID, AtMS: msg.ReceivedAtMS}, Moderator: "Channel rules", User: msg.User, RuleID: reason}
}

type catch struct {
	ID   string `json:"id"`
	User string `json:"user"`
	Rule string `json:"rule"`
	AtMS int64  `json:"at_ms"`
	Text string `json:"text,omitempty"`
}

// Keep a bounded index without making another copy of deleted or held text.
func (s *Service) logCatch(ctx context.Context, stream string, msg Message, reason string) error {
	data, err := json.Marshal(catch{ID: msg.ID, User: msg.User, Rule: reason, AtMS: msg.ReceivedAtMS})
	if err != nil {
		return err
	}
	subject := "chatcatch." + strings.ReplaceAll(reason, " ", "-") + "." + stream
	_, err = s.js.Publish(ctx, subject, data)
	return errors.Join(err, s.record(ctx, ruleAction(msg, "log", reason)))
}

func (s *Service) recentCatches(ctx context.Context, channel string, from caller) ([]catch, error) {
	if _, err := s.screening(ctx, channel, from, nil, time.Time{}); err != nil {
		return nil, err
	}
	stream, _ := streamFor(channel)
	entries, err := read(ctx, s.catches, "chatcatch.*."+stream)
	if err != nil {
		return nil, err
	}
	history, err := s.recent(ctx, channel, from)
	if err != nil {
		return nil, err
	}
	texts := map[string]string{}
	for _, msg := range history.Messages {
		texts[msg.ID] = msg.Text
	}
	out := make([]catch, len(entries))
	for i, entry := range entries {
		c := &out[len(out)-1-i]
		if err := json.Unmarshal(entry.Data(), c); err != nil {
			return nil, err
		}
		c.Text = texts[c.ID]
	}
	return out, nil
}
