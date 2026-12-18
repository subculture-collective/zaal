package chat

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

type channelTools struct {
	Timers    map[string]timerRule `json:"timers"`
	Counters  map[string]int       `json:"counters"`
	Quotes    map[string]string    `json:"quotes"`
	LastTimer time.Time            `json:"lastTimer"`
}

type toolRequest struct {
	Local   string `json:"local"`
	Zone    string `json:"zone"`
	Action  string `json:"action"`
	Name    string `json:"name"`
	Text    string `json:"text"`
	Seconds int    `json:"seconds"`
	Minimum int    `json:"minimum"`
}

// Retry edits against the latest revision. Only the winning writer may post.
func (s *Service) changeTools(ctx context.Context, stream string, edit func(*channelTools) (bool, error)) (*channelTools, error) {
	key := "tools." + stream
	for range 8 {
		d := &channelTools{Timers: map[string]timerRule{}, Counters: map[string]int{}, Quotes: map[string]string{}}
		var revision uint64
		entry, err := s.state.Get(ctx, key)
		if err == nil {
			revision = entry.Revision()
			if err = json.Unmarshal(entry.Value(), d); err != nil {
				return nil, err
			}
		} else if !errors.Is(err, jetstream.ErrKeyNotFound) {
			return nil, err
		}
		if save, err := edit(d); err != nil || !save {
			return d, err
		}
		raw, err := json.Marshal(d)
		if err != nil {
			return nil, err
		}
		_, err = s.state.Update(ctx, key, raw, revision)
		if !errors.Is(err, jetstream.ErrKeyExists) {
			return d, err
		}
	}
	return nil, &refusal{codeTooFast, "channel busy, try again"}
}

func (s *Service) manageTools(ctx context.Context, channel string, from caller, req toolRequest, now time.Time) (*channelTools, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return nil, err
	}
	if from.id == "" || ownerOf(stream) == "" || ownerOf(stream) != strings.ToLower(from.name) {
		return nil, &refusal{codeForbidden, "only the channel owner can manage chat tools"}
	}
	if req.Action != "list" && (!userIDPattern.MatchString(req.Name) || len(req.Name) > 32) {
		return nil, &refusal{codeBadRequest, "use 1–32 letters, digits or hyphens"}
	}
	var post string
	d, err := s.changeTools(ctx, stream, func(d *channelTools) (bool, error) {
		switch req.Action {
		case "list":
			return false, nil
		case "once", "weekly", "timer", "removeTimer":
			return true, d.editTimer(req, now)
		case "counter", "increment", "removeCounter":
			return true, d.editCounter(req)
		case "quote", "removeQuote":
			return true, d.editQuote(req)
		case "postQuote":
			post = d.Quotes[req.Name]
		case "postCounter":
			post = d.counterText(req.Name)
		default:
			return false, &refusal{codeBadRequest, "unknown chat tool action"}
		}
		if post == "" {
			return false, &refusal{codeNotFound, "entry no longer exists"}
		}
		return false, nil
	})
	if err == nil && post != "" {
		_, err = s.SendAutomation(ctx, channel, req.Action+"-"+req.Name, post)
	}
	return d, err
}
