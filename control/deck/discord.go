package deck

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/subculture-collective/zaal/control/preview"
	"github.com/subculture-collective/zaal/control/vod"
)

const hookPattern = `https://discord\.com/api/webhooks/[0-9]+/[A-Za-z0-9_-]+`

var webhook = regexp.MustCompile("^" + hookPattern + "$")
var embeddedHook = regexp.MustCompile(hookPattern)

func discordAAD(channelID string) []byte { return []byte("zaal deck discord v1 " + channelID) }

// ConfigureNotes enables downloads even when the optional Discord key is absent.
func (h *Handler) ConfigureNotes(recordings *vod.Handler, publicURL, keyFile string) error {
	n := &showNotes{recordings: recordings, origin: strings.TrimRight(publicURL, "/")}
	if keyFile != "" {
		raw, err := os.ReadFile(keyFile)
		if err != nil {
			return errors.New("cannot read DECK_DISCORD_KEY_FILE")
		}
		key, err := hex.DecodeString(strings.TrimSpace(string(raw)))
		if err != nil || len(key) != 32 {
			return errors.New("DECK_DISCORD_KEY_FILE must contain 32 bytes as hex")
		}
		block, err := aes.NewCipher(key)
		if err != nil {
			return err
		}
		n.key, err = cipher.NewGCMWithRandomNonce(block)
		if err != nil {
			return err
		}
		n.client = preview.PublicClient()
		n.client.Timeout = 10 * time.Second
		n.client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	}
	h.notes = n
	return nil
}

func discordLength(s string) int {
	count := 0
	for _, r := range s {
		count += utf16.RuneLen(r)
	}
	return count
}

const discordLimit = 2000

// Prefer whole entries, then spaces between words. Count non-BMP runes as
// two UTF-16 units. Never cut a generated Markdown link in half.
func discordMessages(items []note) []string {
	var messages []string
	var current string
	for _, item := range items {
		line := item.markdown()
		if current != "" {
			if discordLength(current)+1+discordLength(line) <= discordLimit {
				current += "\n" + line
				continue
			}
			messages = append(messages, current)
		}
		for {
			cut := discordBreak(line)
			if cut == len(line) {
				break
			}
			if cut == 0 {
				return nil
			}
			messages = append(messages, line[:cut])
			line = strings.TrimPrefix(line[cut:], " ")
		}
		current = line
	}
	if current != "" {
		messages = append(messages, current)
	}
	return messages
}

func discordBreak(line string) int {
	units, space := 0, 0
	for i, r := range line {
		if r == ' ' && !(i == 1 && line[0] == '-') {
			space = i
		}
		units += utf16.RuneLen(r)
		if units <= discordLimit {
			continue
		}
		if space > 0 {
			return space
		}
		// Only the generated links start with an unescaped opening bracket.
		if strings.HasPrefix(line, "[") {
			return 0
		}
		return i
	}
	return len(line)
}

// HTTP errors can contain the full request URL. Never propagate them, a
// redirect location, or the upstream response body to logs or the owner.
func (n *showNotes) send(ctx context.Context, hook string, messages []string) bool {
	for _, content := range messages {
		body, err := json.Marshal(map[string]any{
			"content":          content,
			"allowed_mentions": map[string]any{"parse": []string{}},
		})
		if err != nil {
			return false
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, hook, bytes.NewReader(body))
		if err != nil {
			return false
		}
		req.Header.Set("Content-Type", "application/json")
		resp, err := n.client.Do(req)
		if err != nil {
			return false
		}
		_ = resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return false
		}
	}
	return len(messages) > 0
}
