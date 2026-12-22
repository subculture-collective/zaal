package chat_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go/jetstream"
	"github.com/subculture-collective/zaal/control/chat"
)

// figuresControl answers as controld does: it lists moderators only for the channel's owner.
func figuresControl(t *testing.T) *chat.FollowClient {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var asked struct{ Channel, Actor, Action string }
		_ = json.NewDecoder(r.Body).Decode(&asked)
		if asked.Action == "list" && asked.Actor != "user-"+asked.Channel {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":"channel owner required"}`))
			return
		}
		_, _ = w.Write([]byte(`{"allowed":false,"names":[]}`))
	}))
	t.Cleanup(server.Close)
	return chat.NewFollowClient(server.URL)
}

// The figures come from the entries chatd and controld really write, so each action is carried
// out rather than written by hand where chatd makes it.
func TestChannelFigures(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	cfg := unlimited
	cfg.Control = figuresControl(t)
	s := startStack(ctx, t, cfg)
	js, err := jetstream.New(s.nc)
	if err != nil {
		t.Fatal(err)
	}
	const room = "chat:alice.hang"
	owner := join(ctx, t, s.gateways[0], account{"alice", "streamer"}, room)
	mod := join(ctx, t, s.gateways[1], moderator("mona"), room)
	bob := join(ctx, t, s.gateways[0], viewer("bob"), room)
	elsewhere := join(ctx, t, s.gateways[0], viewer("bob"), "chat:carol.hang")
	from := time.Now().UnixMilli()

	first := bob.send(ctx, t, "first")
	mod.rpc(ctx, t, "chat:delete", map[string]any{"id": first.ID, "user_id": bob.id}, nil)
	mod.rpc(ctx, t, "chat:warn", map[string]any{"user_id": bob.id, "reason": "be kind"}, nil)
	var warning chat.Warning
	bob.rpc(ctx, t, "chat:warning", nil, &warning)
	// The viewer's own entry: it must not make them a moderator.
	bob.rpc(ctx, t, "chat:ack", map[string]any{"id": warning.ID}, nil)
	mod.rpc(ctx, t, "chat:note", map[string]any{"user_id": bob.id, "reason": "private"}, nil)
	mod.rpc(ctx, t, "chat:timeout", map[string]any{"user_id": bob.id, "seconds": 60}, nil)
	mod.rpc(ctx, t, "chat:unban", map[string]any{"user_id": bob.id}, nil)
	mod.rpc(ctx, t, "chat:ban", map[string]any{"user_id": bob.id}, nil)
	mod.rpc(ctx, t, "chat:unban", map[string]any{"user_id": bob.id}, nil)
	mod.rpc(ctx, t, "chat:slow", map[string]any{"seconds": 1}, nil)
	mod.rpc(ctx, t, "chat:links", map[string]any{"hold": true}, nil)
	mod.rpc(ctx, t, "chat:links", map[string]any{"hold": false}, nil)
	mod.rpc(ctx, t, "chat:emoteonly", map[string]any{"on": false}, nil)
	mod.rpc(ctx, t, "chat:delay", map[string]any{"seconds": 0}, nil)
	mod.rpc(ctx, t, "chat:clear", nil, nil)
	mod.rpc(ctx, t, "chat:slow", map[string]any{"seconds": 0}, nil)

	// A nuke deletes each message as a deletion of its own, which is what counts.
	owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": map[string]any{"terms": []string{"spam here"}, "blocked": "delete"}}, nil)
	bob.send(ctx, t, "buy this")
	var preview struct{ Preview string }
	mod.rpc(ctx, t, "chat:nuke_preview", map[string]any{"phrase": "buy"}, &preview)
	mod.rpc(ctx, t, "chat:nuke_confirm", map[string]any{"preview": preview.Preview}, nil)
	// The screening rule deletes this one by itself.
	bob.refused(ctx, t, "chat:send", map[string]any{"text": "spam here"}, 430, "channel rules")

	write := func(a chat.Action) {
		t.Helper()
		a.AtMS = time.Now().UnixMilli()
		if a.Channel == "" {
			a.Channel = room
		}
		if err := chat.AuditWriter(js)(ctx, a); err != nil {
			t.Fatal(err)
		}
	}
	// controld's title change, raid mode ending by itself, and entries no figure counts.
	write(chat.Action{Event: chat.Event{Type: "channel_info"}, ModeratorID: owner.id, Moderator: "alice", Changes: []chat.Change{{Field: "title", New: "a"}, {Field: "category", New: "b"}}})
	write(chat.Action{Event: chat.Event{Type: "raidmode"}, ModeratorID: "system", Moderator: "Channel rules"})
	for _, kind := range []string{"grant", "vip", "poll", "points_grant", "giveaway", "appeal", "approve", "reject", "log", "hold", "report", "nuke"} {
		write(chat.Action{Event: chat.Event{Type: kind}, ModeratorID: "user-other", Moderator: "other"})
	}
	elsewhere.send(ctx, t, "carol's channel")
	write(chat.Action{Event: chat.Event{Type: "ban", Channel: "chat:carol.hang"}, ModeratorID: mod.id, Moderator: "mona"})

	read := func(m *member, fromMS, toMS int64) chat.Figures {
		t.Helper()
		var figures chat.Figures
		m.rpc(ctx, t, "chat:figures", map[string]any{"channel": room, "from_ms": fromMS, "to_ms": toMS}, &figures)
		return figures
	}
	to := time.Now().Add(time.Minute).UnixMilli()
	got := read(owner, from, to)
	want := []chat.ModeratorTally{
		{ID: mod.id, Name: "mona", Tally: chat.Tally{Deleted: 2, Warns: 1, Timeouts: 1, Bans: 1, Settings: 6}},
		{ID: owner.id, Name: "alice", Tally: chat.Tally{Terms: 1, Settings: 2}},
	}
	if !reflect.DeepEqual(got.Moderators, want) {
		t.Errorf("moderators = %+v, want %+v", got.Moderators, want)
	}
	if want := (chat.Tally{Deleted: 1, Settings: 1}); got.Automatic != want {
		t.Errorf("automatic = %+v, want %+v", got.Automatic, want)
	}
	if want := (chat.Tally{Deleted: 3, Warns: 1, Timeouts: 1, Bans: 1, Terms: 1, Settings: 9}); got.Total != want {
		t.Errorf("total = %+v, want %+v", got.Total, want)
	}
	if got.CountedFromMS != 0 || got.KeptFromMS > from {
		t.Errorf("counted from %d and kept from %d, want a whole count", got.CountedFromMS, got.KeptFromMS)
	}

	// Only what happened inside the range counts, even behind newer entries.
	if got := read(owner, from-time.Hour.Milliseconds(), from); got.Total != (chat.Tally{}) || len(got.Moderators) != 0 {
		t.Errorf("before the actions = %+v", got)
	}

	// Who may read the activity log may read its figures, and nobody else.
	args := map[string]any{"channel": room, "from_ms": from, "to_ms": to}
	mod.refused(ctx, t, "chat:figures", args, 403, "channel owner required")
	bob.refused(ctx, t, "chat:figures", args, 403, "channel owner required")
	owner.refused(ctx, t, "chat:figures", map[string]any{"channel": "chat:carol.hang", "from_ms": from, "to_ms": to}, 403, "channel owner required")
	owner.refused(ctx, t, "chat:figures", map[string]any{"channel": room, "from_ms": to, "to_ms": from}, 400, "time range")
	read(join(ctx, t, s.gateways[0], admin("boss"), room), from, to)

	// A range older than the log keeps says so.
	year := int64(365 * 24 * time.Hour / time.Millisecond)
	if got := read(owner, from-2*year, from-year-1000); got.KeptFromMS < from-year-1000 {
		t.Errorf("kept from %d, want after the range", got.KeptFromMS)
	}
	// So does a log that has dropped entries to stay under its size.
	stream, err := js.Stream(ctx, "CHAT_AUDIT")
	if err != nil {
		t.Fatal(err)
	}
	info, err := stream.Info(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := stream.Purge(ctx, jetstream.WithPurgeSequence(info.State.LastSeq)); err != nil {
		t.Fatal(err)
	}
	if got := read(owner, from, to); got.KeptFromMS <= from {
		t.Errorf("kept from %d, want the oldest entry left, after %d", got.KeptFromMS, from)
	}
}

// A rule change notes how many terms it added to either list, and no term.
func TestTermsAddedAreCounted(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	cfg := unlimited
	cfg.Control = figuresControl(t)
	s := startStack(ctx, t, cfg)
	js, err := jetstream.New(s.nc)
	if err != nil {
		t.Fatal(err)
	}
	const room = "chat:alice.hang"
	owner := join(ctx, t, s.gateways[0], account{"alice", "streamer"}, room)
	from := time.Now().UnixMilli()
	saves := []struct {
		what             string
		terms, permitted []string
		added            int
	}{
		{"adding to both lists", []string{"zebra crossing", "quokka"}, []string{"narwhal"}, 3},
		{"saving again", []string{"zebra crossing", "quokka"}, []string{"narwhal"}, 0},
		{"changing case, spacing and punctuation", []string{"Zebra   Crossing!", "QUOKKA"}, []string{"Narwhal"}, 0},
		{"removing", []string{"quokka"}, nil, 0},
		{"adding one, written twice, and moving one across", []string{"quokka", "axolotl", "Axolotl"}, []string{"quokka"}, 2},
	}
	for _, save := range saves {
		owner.rpc(ctx, t, "chat:screening", map[string]any{"rules": map[string]any{"terms": save.terms, "permitted": save.permitted}}, nil)
	}
	figures := func() chat.Figures {
		t.Helper()
		var got chat.Figures
		owner.rpc(ctx, t, "chat:figures", map[string]any{"channel": room, "from_ms": from, "to_ms": time.Now().Add(time.Minute).UnixMilli()}, &got)
		return got
	}
	got := figures()
	if want := (chat.Tally{Terms: 5, Settings: len(saves)}); got.Total != want || got.TermsUncounted {
		t.Fatalf("figures = %+v, want %+v and nothing uncounted", got, want)
	}
	if len(got.Moderators) != 1 || got.Moderators[0].Tally != got.Total {
		t.Fatalf("moderators = %+v, want alice with the total", got.Moderators)
	}

	stream, err := js.Stream(ctx, "CHAT_AUDIT")
	if err != nil {
		t.Fatal(err)
	}
	for i, save := range saves {
		raw, err := stream.GetMsg(ctx, uint64(i+1))
		if err != nil {
			t.Fatal(err)
		}
		var entry chat.Action
		if err := json.Unmarshal(raw.Data, &entry); err != nil {
			t.Fatal(err)
		}
		if entry.Type != "screening" || entry.TermsAdded == nil || *entry.TermsAdded != save.added {
			t.Errorf("%s: entry %s, want %d terms added", save.what, raw.Data, save.added)
		}
		for _, term := range []string{"zebra", "quokka", "narwhal", "axolotl"} {
			if strings.Contains(strings.ToLower(string(raw.Data)), term) {
				t.Errorf("%s: entry %s holds a term", save.what, raw.Data)
			}
		}
	}

	// An entry written before terms were counted has no number, which is not zero.
	err = chat.AuditWriter(js)(ctx, chat.Action{Event: chat.Event{Type: "screening", Channel: room, AtMS: time.Now().UnixMilli()}, ModeratorID: owner.id, Moderator: "alice"})
	if err != nil {
		t.Fatal(err)
	}
	if got := figures(); got.Total.Terms != 5 || got.Total.Settings != len(saves)+1 || !got.TermsUncounted {
		t.Fatalf("figures = %+v, want the older change marked as uncounted", got)
	}
}

// One request reads only so much of the log every channel shares, and says when it stopped.
func TestChannelFiguresArePartial(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	cfg := unlimited
	cfg.Control = figuresControl(t)
	s := startStack(ctx, t, cfg)
	js, err := jetstream.New(s.nc)
	if err != nil {
		t.Fatal(err)
	}
	const room = "chat:alice.hang"
	const written = chat.AuditPage*chat.FiguresWindows + 50
	from := time.Now().UnixMilli()
	for range written {
		err := chat.AuditWriter(js)(ctx, chat.Action{Event: chat.Event{Type: "ban", Channel: room, AtMS: time.Now().UnixMilli()}, ModeratorID: "user-mona", Moderator: "mona"})
		if err != nil {
			t.Fatal(err)
		}
	}
	owner := join(ctx, t, s.gateways[0], account{"alice", "streamer"}, room)
	var got chat.Figures
	owner.rpc(ctx, t, "chat:figures", map[string]any{"channel": room, "from_ms": from, "to_ms": time.Now().Add(time.Minute).UnixMilli()}, &got)
	// The count stops after its windows, or sooner on a slow machine.
	if got.Total.Bans == 0 || got.Total.Bans >= written || got.Total.Bans%chat.AuditPage != 0 || got.CountedFromMS < from {
		t.Fatalf("figures = %+v, want part of the %d bans and where they start", got, written)
	}
}
