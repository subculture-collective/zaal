// Package intake delivers admitted built-in chat commands to controld.
package intake

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"regexp"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/internal/channelname"
)

const Stream = "CHAT_INTAKE"
const retention = 24 * time.Hour

var kindName = regexp.MustCompile(`^[a-z0-9_-]{1,32}$`)

type Command struct {
	// AfterCommit registers a best-effort notification for a committed command.
	AfterCommit  func(func()) `json:"-"`
	ID           string       `json:"id"`
	Channel      string       `json:"channel"`
	UserID       string       `json:"user_id"`
	User         string       `json:"user"`
	Text         string       `json:"text"`
	ReceivedAtMS int64        `json:"received_at_ms"`
}

// Provision runs on chatd startup alongside the other chat streams.
func Provision(ctx context.Context, js jetstream.JetStream) error {
	_, err := js.CreateOrUpdateStream(ctx, jetstream.StreamConfig{
		Name: Stream, Subjects: []string{"intake.*.*"}, MaxAge: retention, MaxBytes: 256 << 20,
		Duplicates: 10 * time.Minute,
	})
	return err
}

func Publish(ctx context.Context, js jetstream.JetStream, kind string, c Command) error {
	if !kindName.MatchString(kind) || !channelname.Valid(c.Channel) || c.ID == "" {
		return fmt.Errorf("invalid command subject or ID")
	}
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	_, err = js.Publish(ctx, "intake."+kind+"."+c.Channel, data, jetstream.WithMsgID(c.ID))
	return err
}

// Handlers make all changes through tx. A crash between commit and JetStream
// acknowledgement then cannot apply the command a second time.
type Handlers map[string]func(context.Context, pgx.Tx, Command) error

func (handlers Handlers) handle(ctx context.Context, db *pgxpool.Pool, msg jetstream.Msg) error {
	var c Command
	parts := strings.Split(msg.Subject(), ".")
	if len(parts) != 3 || json.Unmarshal(msg.Data(), &c) != nil || c.Channel != parts[2] || c.ID == "" || c.ID != msg.Headers().Get("Nats-Msg-Id") {
		return msg.Term()
	}
	handler := handlers[parts[1]]
	if handler == nil {
		return fmt.Errorf("unregistered command kind %s", parts[1])
	}
	var notify func()
	c.AfterCommit = func(f func()) { notify = f }
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		result, err := tx.Exec(ctx, "INSERT INTO chat_intake_receipts(message_id) VALUES($1) ON CONFLICT DO NOTHING", c.ID)
		if err != nil || result.RowsAffected() == 0 {
			return err
		}
		return handler(ctx, tx, c)
	})
	if err != nil {
		return err
	}
	if notify != nil {
		notify()
	}
	return msg.DoubleAck(ctx)
}

// Run resumes the durable cursor even when chatd starts after controld.
func (handlers Handlers) Run(ctx context.Context, db *pgxpool.Pool, js jetstream.JetStream) {
	for ctx.Err() == nil {
		err := handlers.consume(ctx, db, js)
		if ctx.Err() != nil {
			return
		}
		log.Printf("chat intake: %v", err)
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func (handlers Handlers) consume(ctx context.Context, db *pgxpool.Pool, js jetstream.JetStream) error {
	consumer, err := js.CreateOrUpdateConsumer(ctx, Stream, jetstream.ConsumerConfig{
		Durable: "controld", AckPolicy: jetstream.AckExplicitPolicy, AckWait: 30 * time.Second,
	})
	if err != nil {
		return err
	}
	sub, err := consumer.Consume(func(msg jetstream.Msg) {
		op, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if err := handlers.handle(op, db, msg); err != nil {
			log.Printf("chat intake: %v", err)
			_ = msg.NakWithDelay(5 * time.Second)
		}
	}, jetstream.PullMaxMessages(1))
	if err != nil {
		return err
	}
	select {
	case <-ctx.Done():
		sub.Stop()
		<-sub.Closed()
		return ctx.Err()
	case <-sub.Closed():
		return fmt.Errorf("consumer stopped")
	}
}

func Prune(ctx context.Context, db *pgxpool.Pool) error {
	_, err := db.Exec(ctx, "DELETE FROM chat_intake_receipts WHERE handled_at < $1", time.Now().Add(-2*retention))
	return err
}

// QuestionText returns the body of a complete !question command. Chatd
// trims messages before admission. Keep the viewer's internal spacing.
func QuestionText(text string) string {
	if !strings.HasPrefix(text, "!") {
		return ""
	}
	i := strings.IndexFunc(text, unicode.IsSpace)
	if i < 0 || !strings.EqualFold(text[:i], "!question") {
		return ""
	}
	return strings.TrimSpace(text[i:])
}

// MatchesPrefix treats an empty command as automatic link collection.
func MatchesPrefix(text, prefix string) bool {
	if prefix == "" {
		return true
	}
	words := strings.Fields(text)
	return len(words) > 0 && strings.EqualFold(words[0], prefix)
}
