package vod

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/follow"
	"github.com/subculture-collective/zaal/control/qoe"
)

func TestSummary(t *testing.T) {
	ct := newClipTest(t)
	ctx := t.Context()
	if err := follow.Migrate(ctx, ct.pool); err != nil {
		t.Fatal(err)
	}
	if err := qoe.Migrate(ctx, ct.pool); err != nil {
		t.Fatal(err)
	}
	ct.h.WithStats(ct.pool)
	clipRecording(ct.m, 2, 2, true, clipStart.Add(time.Minute))
	var user *auth.User
	ct.mux.HandleFunc("GET /api/vods/{broadcast}/{recording}/summary", ct.h.Summary(func(*http.Request) (*auth.User, error) { return user, nil }))
	path := "/api/vods/alice.hang/" + rec + "/summary"
	for _, tc := range []struct {
		u      *auth.User
		status int
	}{{nil, 401}, {&auth.User{Name: "Alice", Role: auth.Viewer}, 403}, {&auth.User{Name: "Bob", Role: auth.Streamer}, 403}, {&auth.User{Name: "Bob", Role: auth.Admin}, 200}} {
		user = tc.u
		w := ct.do("GET", path, "")
		if w.Code != tc.status || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("%v: %d %s", user, w.Code, w.Body)
		}
	}
	user = &auth.User{Name: "Alice", Role: auth.Streamer}
	read := func() summary {
		w := ct.do("GET", path, "")
		var got summary
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		return got
	}
	if got := read(); got.QoE != "" || got.Peak != nil || got.Average != nil || got.Messages != nil {
		t.Fatal(got)
	}
	_, err := ct.pool.Exec(ctx, `WITH owner AS (INSERT INTO users(email,name,password_hash,role) VALUES('alice@example.com','Alice','x','streamer') RETURNING id)
 INSERT INTO follows(follower_id,channel_id,created_at) SELECT $1,id,$2 FROM owner`, ct.user, clipStart)
	if err != nil {
		t.Fatal(err)
	}
	_, err = ct.pool.Exec(ctx, `INSERT INTO clips(id,user_id,broadcast,recording,duration_ms,renditions)
 VALUES ('one',$1,'alice.hang',$2,1000,'{}'),('other',$1,'bob.hang',$2,1000,'{}')`, ct.user, rec)
	if err != nil {
		t.Fatal(err)
	}
	_, err = ct.pool.Exec(ctx, `INSERT INTO qoe_events(received_at,sent_at,session,broadcast,type,tier,ms)
 SELECT $1::timestamptz+offset_s*interval '1 second',now(),sid,b,'latency','live',120
 FROM (VALUES (0,'a','alice.hang'),(1,'a','alice.hang'),(2,'b','alice.hang'),(6,'a','alice.hang'),(8,'c','alice.hang'),(3,'d','bob.hang')) x(offset_s,sid,b)`, clipStart)
	if err != nil {
		t.Fatal(err)
	}
	ct.h.ReplayCount = func(_ context.Context, b string, from, to time.Time) (int, error) {
		if b != "alice.hang" || !from.Equal(clipStart) || to.Sub(from) != 8*time.Second {
			t.Fatal(b, from, to)
		}
		return 7, nil
	}
	got := read()
	if got.Clips != 1 || got.Peak == nil || *got.Peak != 2 || got.Average == nil || *got.Average != 1.5 || got.Follows == nil || *got.Follows != 1 || got.Messages == nil || *got.Messages != 7 || !strings.Contains(got.QoE, "MoQ share") {
		t.Fatalf("%+v", got)
	}
}
