package ingest

import (
	"fmt"
	"strconv"
	"strings"
)

// Slot is one streamer's ports on the ingest gateway. Each broadcast has its own, because a
// `moq import` listener bridges exactly one (services/ingest/README.md#several-streams).
type Slot struct {
	// Broadcast is the stream's name, such as alice.hang.
	Broadcast string
	// SRT is the UDP port; WHIP the TCP and UDP port; RTMP the TCP port, or 0 for none.
	SRT, WHIP, RTMP int
	// Mix is the Stage mix's loopback port, or 0 for none.
	Mix int
}

// ParseStreams reads the streams that ingest.sh takes, `INGEST_STREAMS` in
// /etc/switch-tv/streams.env: space-separated `<name>.hang:<srt>:<whip>[:<rtmp>[:<mix>]]`, with
// an empty RTMP port for none. The slots are keyed by broadcast.
func ParseStreams(spec string) (map[string]Slot, error) {
	slots := map[string]Slot{}
	for _, field := range strings.Fields(spec) {
		parts := strings.Split(field, ":")
		if len(parts) < 3 || len(parts) > 5 || parts[0] == "" {
			return nil, fmt.Errorf("stream %q: want <name>.hang:<srt-port>:<whip-port>[:<rtmp-port>[:<mix-port>]]", field)
		}
		slot := Slot{Broadcast: parts[0]}
		for i, dst := range []*int{&slot.SRT, &slot.WHIP, &slot.RTMP, &slot.Mix} {
			if i+1 >= len(parts) || parts[i+1] == "" {
				if i < 2 {
					return nil, fmt.Errorf("stream %q: the SRT and WHIP ports are required", field)
				}
				continue
			}
			port, err := strconv.Atoi(parts[i+1])
			if err != nil || port < 1 || port > 65535 {
				return nil, fmt.Errorf("stream %q: %q is not a port", field, parts[i+1])
			}
			*dst = port
		}
		if _, dup := slots[slot.Broadcast]; dup {
			return nil, fmt.Errorf("stream %q is listed twice", slot.Broadcast)
		}
		slots[slot.Broadcast] = slot
	}
	return slots, nil
}
