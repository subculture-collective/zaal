package chat

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

// ActiveBan links a retained audit entry to the exact ban still in effect.
type ActiveBan struct {
	Source      string
	Channel     string
	ModeratorID string
	At          time.Time
}

// ActiveBans reads only the fields needed for an independent account review.
// A successful appeal (including shortening), unban or replacement invalidates
// the old revision even if writing the subsequent audit entry failed.
func ActiveBans(ctx context.Context, js jetstream.JetStream, user string, since time.Time) ([]ActiveBan, error) {
	if js == nil || !userIDPattern.MatchString(user) {
		return nil, errors.New("chat unavailable or invalid user")
	}
	audit, err := js.Stream(ctx, auditStream)
	if err != nil {
		return nil, err
	}
	state, err := js.KeyValue(ctx, stateBucket)
	if err != nil {
		return nil, err
	}
	rows, err := consume(ctx, audit, jetstream.ConsumerConfig{FilterSubject: auditUserSubject + user, DeliverPolicy: jetstream.DeliverByStartTimePolicy, OptStartTime: &since}, 0)
	if err != nil {
		return nil, err
	}
	var bans []ActiveBan
	seen := make(map[uint64]bool)
	for _, row := range rows {
		var entry struct {
			Type        string `json:"type"`
			Channel     string `json:"channel"`
			ModeratorID string `json:"moderator_id"`
			Revision    uint64 `json:"ban_revision"`
			AtMS        int64  `json:"at_ms"`
		}
		if err := json.Unmarshal(row.Data(), &entry); err != nil {
			return nil, err
		}
		if entry.Type != "ban" || entry.Revision == 0 || entry.ModeratorID == "" || seen[entry.Revision] {
			continue
		}
		stream, err := streamFor(entry.Channel)
		if err != nil {
			return nil, err
		}
		current, err := state.Get(ctx, banKey(stream, user))
		if errors.Is(err, jetstream.ErrKeyNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if current.Revision() != entry.Revision {
			continue
		}
		meta, err := row.Metadata()
		if err != nil {
			return nil, err
		}
		seen[entry.Revision] = true
		bans = append(bans, ActiveBan{
			Source:  fmt.Sprintf("%d/%d", meta.Sequence.Stream, entry.Revision),
			Channel: entry.Channel, ModeratorID: entry.ModeratorID, At: time.UnixMilli(entry.AtMS).UTC(),
		})
	}
	return bans, nil
}
