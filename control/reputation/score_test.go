package reputation

import (
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
)

func TestScore(t *testing.T) {
	now := time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)
	ban := func(source string, days int) chat.ActiveBan {
		return chat.ActiveBan{Source: source, At: now.AddDate(0, 0, -days), Channel: "chat:" + source + ".hang"}
	}
	decisions := map[string]string{"a": "confirm", "b": "confirm", "c": "exclude", "d": "confirm", "e": "confirm", "f": "confirm", "g": "confirm"}
	for _, tc := range []struct {
		name  string
		bans  []chat.ActiveBan
		want  int
		count int
	}{
		{"new", nil, -1, 0},
		{"unreviewed", []chat.ActiveBan{ban("unknown", 1)}, -1, 1},
		{"corrected", []chat.ActiveBan{ban("c", 1)}, -1, 1},
		{"duplicate", []chat.ActiveBan{ban("a", 1), ban("a", 1)}, 80, 1},
		{"coordinated", []chat.ActiveBan{ban("b", 1), ban("a", 1)}, 80, 2},
		{"decay", []chat.ActiveBan{ban("b", 30), ban("a", 29)}, 70, 2},
		{"appeal removed a", []chat.ActiveBan{ban("b", 30)}, 90, 1},
		{"expired or future", []chat.ActiveBan{ban("a", 90), ban("b", -1)}, -1, 0},
		{"floor", []chat.ActiveBan{ban("a", 1), ban("b", 2), ban("d", 3), ban("e", 4), ban("f", 5), ban("g", 6)}, 0, 6},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := calculate(now, tc.bans, decisions, "admin")
			got := -1
			if r.Score != nil {
				got = *r.Score
			}
			if r.Version != "v1" || got != tc.want || len(r.Bans) != tc.count {
				t.Fatalf("score %d, review %+v", got, r)
			}
			total := 100
			for _, b := range r.Bans {
				total -= b.Points
			}
			if r.Score != nil && total != got {
				t.Fatal("explanation does not sum to score")
			}
		})
	}
}
