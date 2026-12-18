package deck

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestSource(t *testing.T) {
	ctx := t.Context()
	db := submitDB.Pool(t)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	var owner string
	if err := db.QueryRow(ctx, "INSERT INTO users(name,email,role,password_hash) VALUES('Owner','owner@example.org','streamer','x') RETURNING id").Scan(&owner); err != nil {
		t.Fatal(err)
	}
	exec("INSERT INTO users(name,email,role,password_hash) VALUES('Other','other@example.org','streamer','x')")
	exec("INSERT INTO deck_segments(channel_id,name) VALUES($1,'Opening')", owner)
	exec(`INSERT INTO deck_items(channel_id,kind,url,normalized_url,status,title,position,segment_id,on_screen_at)
 SELECT u.id,'article','private','private',v.status,v.title,v.pos,
 CASE WHEN v.grouped THEN s.id END,CASE WHEN v.playing THEN now() END
 FROM users u LEFT JOIN deck_segments s ON s.channel_id=u.id
 JOIN (VALUES ('Owner','approved','Earlier',0,true,false),
 ('Owner','approved','Current',1,true,true),
 ('Owner','pending','Pending',2,true,false),
 ('Owner','played','Finished',3,true,true),
 ('Owner','approved','Later',0,false,false),
 ('Other','approved','Foreign',0,false,true)) AS v(name,status,title,pos,grouped,playing) ON v.name=u.name`)
	exec(`UPDATE deck_items SET title_override='Override',trigger_warning='flashes',moderator_notes='private',
 prep_note='private',raw_message='private',submitter_name='private',extracted_text='private',enrichment='{"summary":"private"}'
 WHERE title='Current'`)
	h := New(db, nil)
	read := func(query string, status int, want string) {
		t.Helper()
		w := httptest.NewRecorder()
		h.Source(w, httptest.NewRequest("GET", "/api/channel/deck/source"+query, nil), owner)
		if w.Code != status || w.Header().Get("Cache-Control") != "no-store" || strings.TrimSpace(w.Body.String()) != want {
			t.Fatalf("source %s: %d %s", query, w.Code, w.Body.String())
		}
	}
	read("?channel=Other", 200, `{"title":"Override","trigger_warning":"flashes"}`)
	read("?next=1", 200, `{"title":"Override","trigger_warning":"flashes","up_next":"Later"}`)
	exec(`INSERT INTO deck_questions(channel_id,submitter_id,body,status,showing)
 SELECT $1,id,'Selected?', 'approved',true FROM users WHERE name='Other'`, owner)
	read("", 200, `{"title":"Override","trigger_warning":"flashes","question":"Selected?"}`)
	read("?next=1", 200, `{"title":"Override","trigger_warning":"flashes","up_next":"Later","question":"Selected?"}`)
	exec("UPDATE deck_questions SET showing=false")
	exec("UPDATE deck_items SET title=NULL WHERE title='Later'")
	exec("UPDATE deck_items SET title_override=NULL WHERE title='Current'")
	read("?next=1", 200, `{"title":"Current","trigger_warning":"flashes"}`)
	exec("UPDATE deck_items SET status='played' WHERE title='Current'")
	read("?next=1", 200, "null")
	exec("UPDATE users SET role='viewer' WHERE id=$1", owner)
	read("", 403, `{"error":"channel access ended"}`)
}
