package chat

import (
	"encoding/json"
	"hash/fnv"
	"log"

	"github.com/nats-io/nats.go"
)

// nameColors are the colours a sender's name can have. A message carries the
// colour's name, as no one value reads on both the light and the dark themes:
// web/src/styles/zaal.css gives each theme its --name-<colour>.
var nameColors = []string{"red", "orange", "gold", "green", "teal", "cyan", "blue", "indigo", "purple", "pink"}

// colorFor picks a user's name colour: the same one every time.
func colorFor(userID string) string {
	hash := fnv.New32a()
	_, _ = hash.Write([]byte(userID)) // Never fails.
	return nameColors[hash.Sum32()%uint32(len(nameColors))]
}

// badgeVIP marks a message from one of the channel's VIPs.
const badgeVIP = "vip"

// badgesFor are the badges a sender's role gives them.
func badgesFor(role string) []string {
	switch role {
	case "streamer", "moderator", "admin":
		return []string{role}
	}
	return []string{}
}

// complete gives a message logged before chat stamped them its colour and, as
// the sender's role then is not known, no badges. Clients rely on both.
func (m *Message) complete() {
	if m.Color == "" {
		m.Color, m.Badges = colorFor(m.UserID), []string{}
	}
}

// NotifyRoom tells connected clients to reread channel data. Only a hint
// travels over the public room subject, never viewer-specific data.
func NotifyRoom(nc *nats.Conn) func(string, string) {
	return func(name, kind string) {
		stream, err := streamFor(channelPrefix + name + ".hang")
		if err != nil {
			return
		}
		data, _ := json.Marshal(map[string]string{"type": kind})
		if err := nc.Publish(liveSubject+stream, data); err != nil {
			log.Print("chat: room update failed")
		}
	}
}
