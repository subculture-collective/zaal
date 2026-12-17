package chat

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/nats-io/nats.go/jetstream"
)

type commands struct {
	Prefix string `json:"prefix"`
	Lines  string `json:"lines"`
}

const commandPrefixes = "!?#.$%+-~"

var commandName = regexp.MustCompile("^[a-z0-9-]{1,32}$")
var variable = regexp.MustCompile(`\$\((user|query|[1-9])\)`)

func (c commands) parse() (map[string]string, error) {
	if len(c.Prefix) != 1 || !strings.Contains(commandPrefixes, c.Prefix) || len(c.Lines) > 8192 {
		return nil, &refusal{codeBadRequest, "invalid prefix or commands exceed 8192 bytes"}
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

// Only scan the template. User input is literal even when it contains variables.
func (c commands) expand(user, text string) (string, string) {
	input, ok := strings.CutPrefix(text, c.Prefix)
	if !ok || utf8.RuneCountInString(text) > maxTextRunes {
		return "", ""
	}
	name, query, _ := strings.Cut(input, " ")
	rules, err := c.parse()
	if err != nil || rules[name] == "" {
		return "", ""
	}
	query = strings.TrimSpace(query)
	args := strings.Fields(query)
	out := variable.ReplaceAllStringFunc(rules[name], func(token string) string {
		switch token {
		case "$(user)":
			return user
		case "$(query)":
			return query
		}
		if i := int(token[2] - '1'); i < len(args) {
			return args[i]
		}
		return ""
	})
	reply, err := cleanText(out)
	if err != nil {
		return "", ""
	}
	return name, reply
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
	if name, reply := c.expand(msg.User, msg.Text); reply != "" {
		// A refused reply cannot undo the already delivered human message.
		_, _ = s.SendAutomation(ctx, msg.Channel, "command-"+name, reply)
	}
}
