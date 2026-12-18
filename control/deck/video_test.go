package deck

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/intake"
)

func TestVideo(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	owner, helper := &auth.User{ID: uuid.NewString(), Role: auth.Streamer}, &auth.User{ID: uuid.NewString(), Role: auth.Viewer}
	item := uuid.NewString()
	exec := func(sql string, args ...any) {
		t.Helper()
		_, err := db.Exec(ctx, sql, args...)
		check(err)
	}
	exec(`INSERT INTO users(id,name,email,role,password_hash) VALUES
 ($1,'Owner','a@example.org','streamer','x'), ($2,'Helper','b@example.org','viewer','x')`, owner.ID, helper.ID)
	exec("INSERT INTO deck_helpers VALUES($1,$2,true,false,true)", owner.ID, helper.ID)
	exec(`INSERT INTO deck_items(id,channel_id,status,kind,url,normalized_url,title,title_override,moderator_notes)
 VALUES ($1,$2,'approved','article','https://example.org','https://example.org','Original','Headline','private')`, item, owner.ID)

	var actor *auth.User
	h := New(db, func(*http.Request) (*auth.User, error) { return actor, nil })
	var posts []intake.BotReply
	var sendErr error
	h.Announce = func(_ context.Context, r intake.BotReply) error {
		posts = append(posts, r)
		return sendErr
	}
	mux := http.NewServeMux()
	h.Routes(mux)
	post := func(id string, want int) {
		t.Helper()
		r := httptest.NewRequest("PUT", "/api/channels/Owner/deck/"+id, strings.NewReader(`{"action":"post"}`))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("post got %d want %d: %s", w.Code, want, w.Body)
		}
	}
	command := func(name string) {
		t.Helper()
		check(pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
			return h.Video(ctx, tx, intake.Command{Channel: name, ID: "video-command"})
		}))
	}
	post(item, 401)
	actor = owner
	command("owner")
	post(item, 409)
	exec("UPDATE deck_items SET on_screen_at=now()")
	command("other")
	post(uuid.NewString(), 409)
	actor = helper
	post(item, 403)
	if len(posts) != 0 {
		t.Fatal("posted while idle, stale or unauthorized")
	}
	command("owner")
	want := intake.BotReply{Channel: "owner", ID: "video-command", Text: "Headline https://example.org", NowPlaying: true}
	if len(posts) != 1 || posts[0] != want {
		t.Fatalf("command posts: %+v", posts)
	}
	exec("UPDATE deck_helpers SET can_set_now_playing=true")
	exec("UPDATE deck_items SET title_override=NULL")
	post(item, 204)
	if len(posts) != 2 || posts[1].Text != "Original https://example.org" || !posts[1].NowPlaying || posts[1].ID == "" {
		t.Fatalf("desk posts: %+v", posts)
	}
	sendErr = intake.ErrVideoCooldown
	post(item, 429)
	command("owner")
	exec("DELETE FROM deck_helpers")
	post(item, 403)
	exec("UPDATE deck_items SET status='played', played_at=now()")
	actor = owner
	command("owner")
	post(item, 409)
	if len(posts) != 4 {
		t.Fatalf("unexpected posts: %+v", posts)
	}
}

func TestVideoText(t *testing.T) {
	const link = "https://example.org/article"
	if videoText("", link) != link || videoText("A\n\tB", link) != "A B "+link {
		t.Fatal("missing or multiline title")
	}
	long := videoText(strings.Repeat("界", 500), link)
	if !utf8.ValidString(long) || utf8.RuneCountInString(long) != chat.MaxTextRunes || !strings.HasSuffix(long, " "+link) {
		t.Fatal("title displaced link")
	}
}
