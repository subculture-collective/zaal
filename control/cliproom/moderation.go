package cliproom

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/channelname"
)

// RunModeration follows the same durable deletion markers as chat history.
// Live delivery and the separate moderator audit write can both fail.
func RunModeration(ctx context.Context, db *pgxpool.Pool, js jetstream.JetStream) {
	for ctx.Err() == nil {
		consumer, err := js.CreateOrUpdateConsumer(ctx, "CHAT_DELETIONS", jetstream.ConsumerConfig{
			Durable: "cliproom_moderation", FilterSubject: "chatdel.*.hang", AckPolicy: jetstream.AckExplicitPolicy,
		})
		if err == nil {
			var sub jetstream.ConsumeContext
			sub, err = consumer.Consume(func(msg jetstream.Msg) {
				var event chat.Event
				if json.Unmarshal(msg.Data(), &event) != nil || event.Channel != "chat:"+strings.TrimPrefix(msg.Subject(), "chatdel.") {
					_ = msg.Term()
					return
				}
				op, cancel := context.WithTimeout(ctx, 5*time.Second)
				defer cancel()
				if err := clearPending(op, db, event); err != nil {
					log.Printf("clip room: clear pending: %v", err)
					_ = msg.NakWithDelay(2 * time.Second)
					return
				}
				_ = msg.Ack()
			})
			if err == nil {
				select {
				case <-ctx.Done():
					sub.Stop()
					return
				case <-sub.Closed():
				}
			}
		}
		if err != nil {
			log.Printf("clip room: subscribe to moderation: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func clearPending(ctx context.Context, db *pgxpool.Pool, event chat.Event) error {
	broadcast, ok := strings.CutPrefix(event.Channel, "chat:")
	if !ok || !channelname.ValidBroadcast(broadcast) || (event.Type != "ban" && event.Type != "timeout") || uuid.Validate(event.UserID) != nil {
		return nil
	}
	return pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		owner, err := channelOwner(ctx, tx, strings.TrimSuffix(broadcast, ".hang"))
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}
		if err := lockRoom(ctx, tx, owner); err != nil {
			return err
		}
		// A command awaiting redelivery must not restore a removed item. Conversely
		// a late restriction must leave later submissions alone after an unban.
		at := time.UnixMilli(event.AtMS)
		_, err = tx.Exec(ctx, `INSERT INTO cliproom_last_submission(channel_id,viewer_id,submitted_at,cleared_through)
 SELECT $1,id,'-infinity',$3 FROM users WHERE id=$2
 ON CONFLICT(channel_id,viewer_id) DO UPDATE SET cleared_through=greatest(cliproom_last_submission.cleared_through,excluded.cleared_through)`, owner, event.UserID, at)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `DELETE FROM cliproom_items WHERE channel_id=$1 AND submitter=$2 AND NOT approved AND submitted_at <= $3`, owner, event.UserID, at)
		return err
	})
}
