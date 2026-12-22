package events

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

// RunAppeals records each chat ban appeal in its channel's history. chatd keeps
// appeals in JetStream; this reads them from there, so the history also gets
// those sent while controld was down. They are not published live.
func RunAppeals(ctx context.Context, db *pgxpool.Pool, nc *nats.Conn) {
	js, err := jetstream.New(nc)
	if err != nil {
		log.Printf("channel appeals: %v", err)
		return
	}
	for ctx.Err() == nil {
		// chatd creates the stream, so until it has run there is nothing to read.
		consumer, err := js.CreateOrUpdateConsumer(ctx, "CHAT_APPEALS", jetstream.ConsumerConfig{
			Durable: "events_appeals", AckPolicy: jetstream.AckExplicitPolicy,
		})
		if err == nil {
			var sub jetstream.ConsumeContext
			sub, err = consumer.Consume(func(msg jetstream.Msg) {
				op, cancel := context.WithTimeout(ctx, 5*time.Second)
				defer cancel()
				if err := recordAppeal(op, db, msg.Subject(), msg.Data()); err != nil {
					log.Printf("channel appeals: %v", err)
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
		if err != nil && !errors.Is(err, jetstream.ErrStreamNotFound) {
			log.Printf("channel appeals: subscribe: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

// recordAppeal keeps one appeal that waits for a decision. The subject is
// chatappeal.<user>.<ban>.<number>.<channel name>.hang. A message with a
// decision replaces the appeal and is no news; one that cannot be read is skipped.
func recordAppeal(ctx context.Context, db *pgxpool.Pool, subject string, data []byte) error {
	var a struct {
		User     string `json:"user"`
		AtMS     int64  `json:"at_ms"`
		Decision string `json:"decision"`
	}
	parts := strings.SplitN(subject, ".", 5)
	if len(parts) != 5 || json.Unmarshal(data, &a) != nil || a.Decision != "" {
		return nil
	}
	var owner string
	err := db.QueryRow(ctx, "SELECT id FROM users WHERE lower(name) = $1 AND role IN ('streamer','admin')",
		strings.TrimSuffix(parts[4], ".hang")).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("find the channel: %w", err)
	}
	// The subject names the appeal, so reading it again adds nothing.
	_, err = db.Exec(ctx, `INSERT INTO channel_events(id, channel_id, at, type, value)
		VALUES($1, $2, $3, 'appeal', $4) ON CONFLICT (id) DO NOTHING`, subject, owner, time.UnixMilli(a.AtMS), a.User)
	return err
}
