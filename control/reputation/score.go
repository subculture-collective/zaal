// Package reputation explains a proposed review priority to site admins.
// Nothing in chat, authorization or enforcement consumes this result.
package reputation

import (
	"cmp"
	"slices"
	"time"

	"github.com/subculture-collective/zaal/control/chat"
)

const (
	lifetime     = 90 * 24 * time.Hour
	decay        = 30 * 24 * time.Hour
	recentPoints = 20
	olderPoints  = 10
)

type outcome struct {
	Source  string    `json:"source"`
	Channel string    `json:"channel"`
	At      time.Time `json:"at"`
	Status  string    `json:"status"`
	Points  int       `json:"points"`
}

type review struct {
	ReadOnly bool      `json:"read_only"`
	Version  string    `json:"version"`
	Score    *int      `json:"score"`
	Bans     []outcome `json:"bans"`
}

func calculate(now time.Time, bans []chat.ActiveBan, decisions map[string]string, actor string) review {
	result := review{Version: "v1", Bans: []outcome{}}
	slices.SortFunc(bans, func(a, b chat.ActiveBan) int {
		return cmp.Or(b.At.Compare(a.At), cmp.Compare(a.Source, b.Source))
	})
	seen := map[string]bool{}
	days := map[time.Time]bool{}
	score := 100
	for _, ban := range bans {
		age := now.Sub(ban.At)
		if age < 0 || age >= lifetime || seen[ban.Source] {
			continue
		}
		seen[ban.Source] = true
		day := ban.At.UTC().Truncate(24 * time.Hour)
		item := outcome{Source: ban.Source, At: ban.At, Channel: ban.Channel, Status: "pending"}
		switch decisions[ban.Source] {
		case "exclude":
			item.Status = "excluded"
		case "confirm":
			switch {
			case days[day]:
				item.Status = "same-day"
			case score == 0:
				item.Status = "floor"
			default:
				days[day] = true
				item.Status = "confirmed"
				item.Points = recentPoints
				if age >= decay {
					item.Points = olderPoints
				}
				score -= item.Points
				result.Score = &score
			}
		default:
			if ban.ModeratorID == actor {
				item.Status = "needs-other-admin"
			}
		}
		result.Bans = append(result.Bans, item)
	}
	return result
}
