package points

import (
	"context"
	"encoding/json"
	"log"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/internal/events"
)

// TrackStreams keeps a stable first-chat key across restarts. The directory
// announces live channels again on startup, and offline when they disappear.
func TrackStreams(db *pgxpool.Pool, publish events.Publish) events.Publish {
	return func(owner, kind, value string) {
		// Consumers of live need the stable stream ID before the announcement.
		defer publish(owner, kind, value)
		if kind != "offline" && kind != "live" {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		query := "DELETE FROM point_streams WHERE channel_id=$1"
		if kind == "live" {
			query = "INSERT INTO point_streams(channel_id) VALUES($1) ON CONFLICT DO NOTHING"
		}
		if _, err := db.Exec(ctx, query, owner); err != nil {
			log.Printf("points: track stream: %v", err)
		}
	}
}

type Live func(context.Context) ([]directory.Channel, error)

func firstChat(ctx context.Context, db *pgxpool.Pool, live Live, m chat.Message) error {
	if m.RuleID != "" || m.Pending || uuid.Validate(m.UserID) != nil {
		return nil
	}
	channels, err := live(ctx)
	if err != nil {
		return err
	}
	for _, c := range channels {
		if m.Channel != "chat:"+c.Broadcast {
			continue
		}
		// Ignore old holds or deliveries from a previous broadcast. The directory
		// can first observe a new stream while servicing this very message.
		if m.ReceivedAtMS < c.StartedAt.Add(-5*time.Second).UnixMilli() {
			return nil
		}
		_, err = db.Exec(ctx, `INSERT INTO point_ledger(channel_id,user_id,entry_key,reason,amount)
            SELECT a.channel_id,u.id,'chat:'||a.stream_id::text,'first_chat',coalesce(s.first_chat,10)
            FROM point_streams a
            JOIN users owner ON owner.id=a.channel_id AND lower(owner.name)=$1
            JOIN users u ON u.id=$2
            LEFT JOIN point_settings s ON s.channel_id=a.channel_id
            CROSS JOIN LATERAL pg_advisory_xact_lock_shared(hashtextextended('points:'||a.channel_id::text,0))
            ON CONFLICT DO NOTHING`, strings.ToLower(c.Name), m.UserID)
		return err
	}
	return nil
}

// RunChat consumes the unsampled, admitted replay stream, including approved
// holds. It starts with new messages rather than awarding historical chat.
func RunChat(ctx context.Context, db *pgxpool.Pool, nc *nats.Conn, live Live) {
	js, err := jetstream.New(nc)
	if err != nil {
		log.Printf("points: %v", err)
		return
	}
	for ctx.Err() == nil {
		consumer, err := js.CreateOrUpdateConsumer(ctx, "CHAT_REPLAY", jetstream.ConsumerConfig{
			Durable: "points_first_chat", FilterSubject: "chatreplay.*.hang.*", DeliverPolicy: jetstream.DeliverNewPolicy, AckPolicy: jetstream.AckExplicitPolicy,
		})
		if err == nil {
			var sub jetstream.ConsumeContext
			sub, err = consumer.Consume(func(msg jetstream.Msg) {
				var m chat.Message
				if json.Unmarshal(msg.Data(), &m) != nil {
					_ = msg.Term()
					return
				}
				op, cancel := context.WithTimeout(ctx, 5*time.Second)
				defer cancel()
				if err := firstChat(op, db, live, m); err != nil {
					log.Printf("points: first chat: %v", err)
					_ = msg.NakWithDelay(5 * time.Second)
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
			log.Printf("points: subscribe: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}
