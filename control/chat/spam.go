package chat

import (
	"regexp"
	"sync"
	"time"
)

type spamLimit struct {
	Max    int    `json:"max"`
	Action string `json:"action"`
}

func (l spamLimit) valid() bool {
	if l.Max == 0 {
		return l.Action == ""
	}
	if l.Max < 1 || l.Max > 100 {
		return false
	}
	switch l.Action {
	case "hold", "delete", "timeout", "log":
		return true
	}
	return false
}

var mention = regexp.MustCompile(`@[a-zA-Z0-9_]+`)

const spamWindow = int64(10 * time.Second / time.Millisecond)

type attempt struct {
	at   int64
	text string
}

// Like the slow-mode pacer, count independently on each chatd. Keep only
// attempts from this viewer in this channel in the last ten seconds.
type spamWindowLog struct {
	mu       sync.Mutex
	attempts map[string][]attempt
	swept    int64
}

func (l *spamWindowLog) match(r screeningRules, msg Message) (string, string) {
	if r.Rate.Max == 0 && r.Repeats.Max == 0 && r.Mentions.Max == 0 {
		return "", ""
	}
	if r.Rate.Max > 0 || r.Repeats.Max > 0 {
		l.mu.Lock()
		defer l.mu.Unlock()
		if l.attempts == nil {
			l.attempts = make(map[string][]attempt)
		}
		cutoff := msg.ReceivedAtMS - spamWindow
		if l.swept <= cutoff {
			for k, entries := range l.attempts {
				if entries[len(entries)-1].at <= cutoff {
					delete(l.attempts, k)
				}
			}
			l.swept = msg.ReceivedAtMS
		}
		key := msg.UserID + " " + msg.Channel
		previous := l.attempts[key]
		recent := previous[:0]
		repeats := 1
		for _, a := range previous {
			if a.at > cutoff {
				recent = append(recent, a)
				if a.text == msg.Text {
					repeats++
				}
			}
		}
		recent = append(recent, attempt{msg.ReceivedAtMS, msg.Text})
		l.attempts[key] = recent
		if r.Rate.Max > 0 && len(recent) > r.Rate.Max {
			return r.Rate.Action, "message rate"
		}
		if r.Repeats.Max > 0 && repeats > r.Repeats.Max {
			return r.Repeats.Action, "repeated message"
		}
	}
	if r.Mentions.Max > 0 && len(mention.FindAllStringIndex(msg.Text, r.Mentions.Max+1)) > r.Mentions.Max {
		return r.Mentions.Action, "too many mentions"
	}
	return "", ""
}
