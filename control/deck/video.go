package deck

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

// Video consumes admitted !video commands. Idle and throttled requests are
// final, so JetStream won't replay them against a later item.
func (h *Handler) Video(ctx context.Context, tx pgx.Tx, c intake.Command) error {
	var owner string
	err := tx.QueryRow(ctx, "SELECT id FROM users WHERE lower(name)=$1 AND role IN ('streamer','admin') FOR SHARE", c.Channel).Scan(&owner)
	if err == nil {
		err = h.postVideo(ctx, tx, owner, "", c.ID)
	}
	if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, intake.ErrVideoCooldown) {
		return nil
	}
	return err
}

func (h *Handler) postVideo(ctx context.Context, tx pgx.Tx, owner, expected, messageID string) error {
	// Keep Finish and switching items from racing the send. Bound the time
	// the sender can hold the item lock if chat is unavailable.
	var channel, title, link string
	err := tx.QueryRow(ctx, `SELECT lower(u.name),coalesce(nullif(i.title_override,''),i.title,''),i.url
 FROM deck_items i JOIN users u ON u.id=i.channel_id
 WHERE i.channel_id=$1 AND u.role IN ('streamer','admin')
 AND i.status='approved' AND i.on_screen_at IS NOT NULL
 AND ($2='' OR i.id=nullif($2,'')::uuid) FOR SHARE OF i`, owner, expected).Scan(&channel, &title, &link)
	if err != nil {
		return err
	}
	if h.Announce == nil {
		return errors.New("chat unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	return h.Announce(ctx, intake.BotReply{NowPlaying: true, Channel: channel, ID: messageID, Text: videoText(title, link)})
}

func videoText(title, link string) string {
	// Keep the full submitted URL, even if the extracted title doesn't fit.
	title = strings.Join(strings.FieldsFunc(title, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}), " ")
	room := chat.MaxTextRunes - utf8.RuneCountInString(link) - 1
	if title == "" || room < 1 {
		return link
	}
	if utf8.RuneCountInString(title) > room {
		title = string([]rune(title)[:room])
	}
	return title + " " + link
}
