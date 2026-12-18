package chat_test

import (
	"context"
	"fmt"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/intake"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
)

func TestCommandIntake(t *testing.T) {
	ctx := t.Context()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	check(err)
	port := uint32(l.Addr().(*net.TCPAddr).Port)
	check(l.Close())
	pg, err := pgtest.Start(port, "")
	check(err)
	defer pg.Stop()
	db, err := pgxpool.New(ctx, pg.URL)
	check(err)
	defer db.Close()
	check(intake.Migrate(ctx, db))
	_, err = db.Exec(ctx, "CREATE TABLE applied (id text, body text)")
	check(err)
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cfg := chat.Config{UserBurst: 100, BatchRate: 1, Blocklist: []string{"spam"}, Builtin: func(channel, text string) string {
		if channel == "demo" && strings.HasPrefix(text, "!test ") {
			return "probe"
		}
		return ""
	}}
	s := startStack(ctx, t, cfg)
	js, err := jetstream.New(s.nc)
	check(err)
	stream, err := js.Stream(ctx, intake.Stream)
	check(err)
	const channel = "chat:demo.hang"
	user := join(ctx, t, s.gateways[0], viewer("alice"), channel)
	mod := join(ctx, t, s.gateways[1], moderator("mod"), channel)
	mod.rpc(ctx, t, "chat:links", map[string]any{"hold": true}, nil)
	user.refused(ctx, t, "chat:send", map[string]any{"text": "!test spam"}, 422, "blocked term")
	user.send(ctx, t, "ordinary message")
	_, err = s.service.SendAutomation(ctx, channel, "timer", "!test auto")
	check(err)
	held := user.send(ctx, t, "!test https://example.com")
	if !held.Pending {
		t.Fatal("not held")
	}
	info, err := stream.Info(ctx)
	check(err)
	if info.State.Msgs != 0 {
		t.Fatal("command escaped admission")
	}
	mod.rpc(ctx, t, "chat:approve", map[string]any{"id": held.ID}, nil)
	raw, err := stream.GetLastMsgForSubject(ctx, "intake.probe.demo")
	check(err)
	if raw.Header.Get("Nats-Msg-Id") != held.ID {
		t.Fatal("wrong message ID")
	}
	ack, err := js.Publish(ctx, raw.Subject, raw.Data, jetstream.WithMsgID(held.ID))
	check(err)
	if !ack.Duplicate {
		t.Fatal("retry was not deduplicated")
	}

	handlers := intake.Handlers{"probe": func(ctx context.Context, tx pgx.Tx, c intake.Command) error {
		_, err := tx.Exec(ctx, "INSERT INTO applied VALUES ($1,$2)", c.ID, c.Text)
		return err
	}}
	run := func(want int) {
		runCtx, stop := context.WithCancel(ctx)
		done := make(chan struct{})
		go func() { defer close(done); handlers.Run(runCtx, db, js) }()
		defer func() { stop(); <-done }()
		waitFor(ctx, t, "commands committed and acknowledged", func() error {
			consumer, err := js.Consumer(ctx, intake.Stream, "controld")
			if err != nil {
				return err
			}
			state, err := consumer.Info(ctx)
			if err != nil {
				return err
			}
			if state.NumAckPending != 0 || state.NumPending != 0 {
				return fmt.Errorf("still pending")
			}
			var count, distinct int
			if err := db.QueryRow(ctx, "SELECT count(*),count(DISTINCT id) FROM applied").Scan(&count, &distinct); err != nil {
				return err
			}
			if count != want || distinct != want {
				return fmt.Errorf("applied %d, distinct %d, want %d", count, distinct, want)
			}
			return nil
		})
	}
	run(1)
	// Commands received during downtime survive. Simulate a lost acknowledgement
	// by replaying the committed ID on a separate stream delivery.
	for i := range 6 {
		user.send(ctx, t, fmt.Sprintf("!test %d", i))
	}
	// Recreate the durable at the beginning to force redelivery of the first command.
	check(js.DeleteConsumer(ctx, intake.Stream, "controld"))
	run(7)
	user.send(ctx, t, "!test after restart")
	run(8)
	var text string
	check(db.QueryRow(ctx, "SELECT body FROM applied WHERE id=$1", held.ID).Scan(&text))
	if text != held.Text {
		t.Fatal(text)
	}
}

func TestBuiltinReply(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	s := startStack(ctx, t, unlimited)
	if err := s.service.ServeReplies(s.nc); err != nil {
		t.Fatal(err)
	}
	reader := join(ctx, t, s.gateways[0], viewer("alice"), "chat:demo.hang")
	c := intake.Command{ID: "same-command", Channel: "demo", User: "alice"}
	for range 2 {
		if err := intake.Reply(ctx, s.nc, c, "you have 120 channel points."); err != nil {
			t.Fatal(err)
		}
	}
	msgs := reader.history(ctx, t).Messages
	if len(msgs) != 1 || msgs[0].User != "zaal" || msgs[0].Text != "@alice you have 120 channel points." {
		t.Fatalf("replayed reply: %+v", msgs)
	}
}
