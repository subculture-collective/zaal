package deck

import (
	"context"
	"errors"
	"testing"

	"github.com/subculture-collective/zaal/control/deck/extract"
)

func TestReadNext(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	var id string
	if err := db.QueryRow(ctx, `INSERT INTO users(name,email,role,password_hash)
 VALUES('Owner','owner@example.com','streamer','x') RETURNING id`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"ok", "miss", "rejected"} {
		if _, err := db.Exec(ctx, `INSERT INTO deck_items(channel_id,url,normalized_url,kind) VALUES($1,$2,$2,'link')`, id, name); err != nil {
			t.Fatal(err)
		}
	}
	read := func(ctx context.Context, raw string) (extract.Metadata, error) {
		switch raw {
		case "ok":
			return extract.Metadata{Kind: "article", Title: "One\x00", Text: "Body"}, nil
		case "miss":
			return extract.Metadata{Kind: "youtube"}, errors.New("unavailable")
		case "rejected":
			if _, err := db.Exec(ctx, `UPDATE deck_items SET status='rejected' WHERE url=$1`, raw); err != nil {
				t.Fatal(err)
			}
			return extract.Metadata{Kind: "article", Title: "stale"}, nil
		default:
			t.Fatal(raw)
			return extract.Metadata{}, nil
		}
	}
	var events []string
	h := &Handler{db: db, Publish: func(owner, kind, value string) {
		if kind != "deck.changed" || value != "" {
			t.Fatalf("unexpected event %s %q", kind, value)
		}
		events = append(events, owner)
	}}
	for n := 0; n < 4; n++ {
		if found, err := h.readNext(ctx, read); err != nil || found != (n < 3) {
			t.Fatalf("step %d: found=%t err=%v", n, found, err)
		}
	}
	if len(events) != 4 || events[0] != id || events[1] != "deck-"+id || events[2] != id || events[3] != "deck-"+id {
		t.Fatalf("notifications: %v", events)
	}
	var count int
	if err := db.QueryRow(ctx, `SELECT count(*) FROM deck_items WHERE enrichment IS NULL AND
 ((url='ok' AND title='One' AND extracted_text='Body' AND kind='article')
 OR (url='miss' AND kind='youtube' AND status='pending')
 OR (url='rejected' AND title IS NULL AND status='rejected'))`).Scan(&count); err != nil || count != 3 {
		t.Fatalf("matched %d: %v", count, err)
	}
}
