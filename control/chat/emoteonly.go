package chat

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Emotes tells a channel's emote codes, by the channel's streamer's name in lower case. The chat
// service has no emotes of its own; controld keeps them.
type Emotes interface {
	Codes(ctx context.Context, channel string) (map[string]bool, error)
}

// emoteCacheTime is how long a channel's codes are trusted, so a new emote counts within it.
const emoteCacheTime = time.Minute

// EmoteClient asks controld's internal API, GET /internal/emotes/{channel}.
type EmoteClient struct {
	base   string
	client *http.Client
	mu     sync.Mutex
	codes  map[string]emoteCodes
}

type emoteCodes struct {
	codes map[string]bool
	until time.Time
}

// NewEmoteClient asks the internal API at base, such as http://127.0.0.1:4485.
func NewEmoteClient(base string) *EmoteClient {
	return &EmoteClient{
		base:   strings.TrimSuffix(base, "/"),
		client: &http.Client{Timeout: 2 * time.Second},
		codes:  map[string]emoteCodes{},
	}
}

// Codes implements Emotes. When controld cannot be reached, the codes it last gave are used, if
// any.
func (c *EmoteClient) Codes(ctx context.Context, channel string) (map[string]bool, error) {
	now := time.Now()
	c.mu.Lock()
	hit, ok := c.codes[channel]
	c.mu.Unlock()
	if ok && now.Before(hit.until) {
		return hit.codes, nil
	}
	codes, err := c.fetch(ctx, channel)
	if err != nil {
		if ok {
			return hit.codes, nil
		}
		return nil, err
	}
	c.mu.Lock()
	// Kept small: the expired entries go once there are many.
	if len(c.codes) >= 10_000 {
		for k, v := range c.codes {
			if !now.Before(v.until) {
				delete(c.codes, k)
			}
		}
	}
	c.codes[channel] = emoteCodes{codes: codes, until: now.Add(emoteCacheTime)}
	c.mu.Unlock()
	return codes, nil
}

func (c *EmoteClient) fetch(ctx context.Context, channel string) (map[string]bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/internal/emotes/"+url.PathEscape(channel), nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("ask for emotes: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()
	switch resp.StatusCode {
	case http.StatusNotFound:
		// No such channel, so no emotes.
		return map[string]bool{}, nil
	case http.StatusOK:
	default:
		return nil, fmt.Errorf("ask for emotes: %s", resp.Status)
	}
	var body struct {
		Emotes []struct {
			Code string `json:"code"`
		} `json:"emotes"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return nil, fmt.Errorf("read emotes: %w", err)
	}
	codes := make(map[string]bool, len(body.Emotes))
	for _, e := range body.Emotes {
		codes[e.Code] = true
	}
	return codes, nil
}

func emoteOnlyKey(stream string) string { return "emoteonly." + stream }

// setEmoteOnly turns emote-only chat on or off.
func (s *Service) setEmoteOnly(ctx context.Context, stream string, on *bool, event *Event) error {
	if on == nil {
		return &refusal{codeBadRequest, "on must be true or false"}
	}
	event.EmoteOnly = on
	var err error
	if *on {
		_, err = s.state.Put(ctx, emoteOnlyKey(stream), nil)
	} else {
		err = s.state.Delete(ctx, emoteOnlyKey(stream))
	}
	if err != nil {
		return fmt.Errorf("set emote-only chat: %w", err)
	}
	return s.publish(stream, event)
}

// checkEmoteOnly refuses a message with anything but the channel's emotes and emoji while
// emote-only chat is on. The streamer, moderators and admins are exempt.
func (s *Service) checkEmoteOnly(ctx context.Context, stream string, from caller, text string) error {
	_, on, err := s.get(ctx, emoteOnlyKey(stream))
	if err != nil || !on || exempt(stream, from) {
		return err
	}
	codes := map[string]bool{}
	if s.emotes != nil && ownerOf(stream) != "" {
		if codes, err = s.emotes.Codes(ctx, ownerOf(stream)); err != nil {
			// Emoji still pass; the channel's own emotes do not, until controld answers.
			log.Printf("chat: emote-only chat in %s: %v", stream, err)
			codes = map[string]bool{}
		}
	}
	if !onlyEmotes(text, codes) {
		return &refusal{codeEmoteOnly, "emote-only chat: send only emotes and emoji"}
	}
	return nil
}

var (
	// A `:shortcode:`, which the web chat shows as its emoji. Which names are emoji is the web
	// chat's catalogue, so any name passes here.
	shortcodePattern = regexp.MustCompile(`^:[A-Za-z0-9_+-]+:`)
	// A keycap: a digit, # or *, then the keycap mark.
	keycapPattern = regexp.MustCompile("^[0-9#*]️?⃣")
	// A word an emote code could be, as the web chat finds them.
	wordPattern = regexp.MustCompile(`^[A-Za-z0-9]+`)
)

// onlyEmotes reports whether text is nothing but emote codes from codes, emoji, shortcodes and
// spaces.
func onlyEmotes(text string, codes map[string]bool) bool {
	for _, field := range strings.Fields(text) {
		for field != "" {
			if r, size := utf8.DecodeRuneInString(field); isEmoji(r) {
				field = field[size:]
			} else if m := keycapPattern.FindString(field); m != "" {
				field = field[len(m):]
			} else if m := shortcodePattern.FindString(field); m != "" {
				field = field[len(m):]
			} else if m := wordPattern.FindString(field); m != "" && codes[m] {
				field = field[len(m):]
			} else {
				return false
			}
		}
	}
	return true
}

// isEmoji is whether r belongs to emoji: pictographs, symbols that are drawn as emoji, and the
// joiners, variation selectors, skin tones, flags and tags that build them.
func isEmoji(r rune) bool {
	switch {
	case r >= 0x1F000 && r <= 0x1FAFF, // pictographs, faces, flags, skin tones
		r >= 0x2600 && r <= 0x27BF,   // miscellaneous symbols, dingbats
		r >= 0x2190 && r <= 0x21FF,   // arrows
		r >= 0x2300 && r <= 0x23FF,   // technical: watch, hourglass, play
		r >= 0x25A0 && r <= 0x25FF,   // shapes
		r >= 0x2900 && r <= 0x297F,   // arrows
		r >= 0x2B00 && r <= 0x2BFF,   // arrows, stars, circles
		r >= 0xE0020 && r <= 0xE007F, // tags, as in subdivision flags
		r == 0x200D, r == 0xFE0E, r == 0xFE0F, r == 0x20E3,
		r == 0x00A9, r == 0x00AE, r == 0x203C, r == 0x2049, r == 0x2122, r == 0x2139,
		r == 0x24C2, r == 0x3030, r == 0x303D, r == 0x3297, r == 0x3299:
		return true
	}
	return false
}
