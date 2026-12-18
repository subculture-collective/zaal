package chat

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/nats-io/nats.go/jetstream"
)

type commands struct {
	Clip   string     `json:"clip,omitempty"`
	API    []apiValue `json:"api,omitempty"`
	Prefix string     `json:"prefix"`
	Lines  string     `json:"lines"`
}

const commandPrefixes = "!?#.$%+-~"

var giveawayPrice = regexp.MustCompile(`^[0-9]{1,10}$`)
var commandName = regexp.MustCompile("^[a-z0-9-]{1,32}$")
var variable = regexp.MustCompile(`\$\((user|query|[1-9]|api:[a-z0-9-]{1,32})\)`)

func (c commands) parse() (map[string]string, error) {
	if len(c.Prefix) != 1 || !strings.Contains(commandPrefixes, c.Prefix) || len(c.Lines) > 8192 {
		return nil, &refusal{codeBadRequest, "invalid prefix or commands exceed 8192 bytes"}
	}
	if c.Clip != "" && (!commandName.MatchString(c.Clip) || c.Clip == "points" || c.Clip == "submit") {
		return nil, &refusal{codeBadRequest, "choose a clip command other than points or submit, with 1–32 lowercase letters, digits or hyphens"}
	}
	seen := map[string]bool{}
	for _, v := range c.API {
		if len(c.API) > 8 || !v.valid() || seen[v.Name] {
			return nil, &refusal{codeBadRequest, "check API names, URLs, fields and limits"}
		}
		seen[v.Name] = true
	}
	rules := map[string]string{}
	for _, line := range strings.Split(c.Lines, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		name, body, _ := strings.Cut(line, " ")
		body, err := cleanText(body)
		if err != nil || !commandName.MatchString(name) || rules[name] != "" || strings.Contains(variable.ReplaceAllString(body, ""), "$(") {
			return nil, &refusal{codeBadRequest, "check command names, duplicate names, replies and variables"}
		}
		matches := apiToken.FindAllStringSubmatch(body, 2)
		if len(matches) > 1 || len(matches) == 1 && !seen[matches[0][1]] {
			return nil, &refusal{codeBadRequest, "use one configured API variable per reply"}
		}
		rules[name] = body
	}
	return rules, nil
}

func (s *Service) commandSettings(ctx context.Context, channel string, from caller, update *commands) (commands, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return commands{}, err
	}
	owner := ownerOf(stream)
	if owner == "" || from.id == "" || strings.ToLower(from.name) != owner || (from.role != "streamer" && from.role != "admin") {
		return commands{}, &refusal{codeForbidden, "channel owner required"}
	}
	if update == nil {
		return s.readCommands(ctx, owner)
	}
	if _, err := update.parse(); err != nil {
		return commands{}, err
	}
	data, err := json.Marshal(update)
	if err == nil {
		_, err = s.state.Put(ctx, "commands."+owner, data)
	}
	return *update, err
}

func (s *Service) readCommands(ctx context.Context, owner string) (commands, error) {
	entry, err := s.state.Get(ctx, "commands."+owner)
	if errors.Is(err, jetstream.ErrKeyNotFound) {
		return commands{Prefix: "!"}, nil
	}
	if err != nil {
		return commands{}, err
	}
	var c commands
	err = json.Unmarshal(entry.Value(), &c)
	return c, err
}

// Clip submissions use a fixed ! prefix independent of custom commands.
// Consult the channel's saved name only for possible invocations.
func (s *Service) commandKind(ctx context.Context, owner, text string) (string, error) {
	if kind := s.builtin(owner, text); kind != "" || !strings.HasPrefix(text, "!") {
		return kind, nil
	}
	c, err := s.readCommands(ctx, owner)
	if err != nil {
		return "", err
	}
	name := c.Clip
	if name == "" {
		name = "clip"
	}
	words := strings.Fields(text)
	if strings.EqualFold(words[0], "!"+name) {
		return "clip", nil
	}
	// Giveaway keywords are per draw. Forward only unclaimed candidates,
	// leaving built-ins, renamed clip commands and custom replies intact.
	if len(words) <= 2 && commandName.MatchString(strings.ToLower(words[0][1:])) &&
		(len(words) == 1 || giveawayPrice.MatchString(words[1])) {
		if _, body, _ := c.match(text); body == "" {
			return "giveaway", nil
		}
	}
	return "", nil
}

// Only scan the template. User input is literal even when it contains variables.
func (c commands) match(text string) (string, string, string) {
	input, ok := strings.CutPrefix(text, c.Prefix)
	if !ok || utf8.RuneCountInString(text) > maxTextRunes {
		return "", "", ""
	}
	name, query, _ := strings.Cut(input, " ")
	rules, err := c.parse()
	if err != nil || rules[name] == "" {
		return "", "", ""
	}
	return name, rules[name], strings.TrimSpace(query)
}

func expand(body, user, query, value string) string {
	args := strings.Fields(query)
	out := variable.ReplaceAllStringFunc(body, func(token string) string {
		switch token {
		case "$(user)":
			return user
		case "$(query)":
			return query
		}
		if strings.HasPrefix(token, "$(api:") {
			return value
		}
		if i := int(token[2] - '1'); i < len(args) {
			return args[i]
		}
		return ""
	})
	reply, err := cleanText(out)
	if err != nil {
		return ""
	}
	return reply
}

func (s *Service) runCommand(ctx context.Context, stream string, msg Message) {
	owner := ownerOf(stream)
	if owner == "" || strings.IndexByte(commandPrefixes, msg.Text[0]) < 0 {
		return
	}
	c, err := s.readCommands(ctx, owner)
	if err != nil {
		return
	}
	name, body, query := c.match(msg.Text)
	if body == "" {
		return
	}
	send := func(ctx context.Context, value string) {
		if reply := expand(body, msg.User, query, value); reply != "" {
			_, _ = s.SendAutomation(ctx, msg.Channel, "command-"+name, reply)
		}
	}
	match := apiToken.FindStringSubmatch(body)
	if match == nil {
		send(ctx, "")
		return
	}
	for _, v := range c.API {
		if v.Name != match[1] {
			continue
		}
		// The human RPC can finish immediately. Drop excess work instead of queuing it.
		select {
		case s.apiSlots <- struct{}{}:
			go func() {
				defer func() { <-s.apiSlots }()
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if value := v.fetch(ctx, s.apiClient); value != "" {
					send(ctx, value)
				}
			}()
		default:
		}
		return
	}
}

// CommandTaken checks the owner's saved clip command and custom replies
// before the desk advertises a giveaway keyword.
func CommandTaken(ctx context.Context, js jetstream.JetStream, owner, keyword string) (bool, error) {
	state, err := js.KeyValue(ctx, stateBucket)
	if err != nil {
		return false, err
	}
	s := Service{state: state}
	c, err := s.readCommands(ctx, owner)
	if err != nil {
		return false, err
	}
	_, body, _ := c.match(keyword)
	return keyword == "!"+c.Clip || body != "", nil
}
