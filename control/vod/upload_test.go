package vod

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
)

// google stands in for Google's three services.
type google struct {
	*httptest.Server
	t *testing.T
	// scope is what the streamer allows, and channel the one they have, if any.
	scope, channel string
	// refuse answers a request, by its path, with an error's status and body instead.
	refuse map[string]func(http.ResponseWriter)
	// made is what each upload began with, and got what it has. dropAfter ends the connection of
	// the part after this many.
	made      []map[string]map[string]string
	got       map[string][]byte
	size      int
	parts     int
	dropAfter int
	// during runs while a part is on its way, by how many came before it. If the request has ended
	// when it returns, YouTube does not have the part.
	during map[int]func(context.Context)
	// status is what YouTube says about a video.
	status  map[string]string
	revoked []string
	tokens  int
}

const (
	refreshToken = "refresh-token-secret"
	accessToken  = "access-token-secret"
	sessionID    = "session-secret"
)

func newGoogle(t *testing.T) *google {
	g := &google{t: t, scope: uploadScope + " " + readScope, channel: "UCalice", refuse: map[string]func(http.ResponseWriter){},
		got: map[string][]byte{}, status: map[string]string{"uploadStatus": "processed"}, dropAfter: -1}
	g.Server = httptest.NewServer(g)
	t.Cleanup(g.Close)
	return g
}

// says is an error as Google writes it.
func says(status int, body string) func(http.ResponseWriter) {
	return func(w http.ResponseWriter) {
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}
}

func reason(name string) string {
	return `{"error":{"code":403,"message":"no","errors":[{"domain":"youtube.quota","reason":"` + name + `"}]}}`
}

func (g *google) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if refuse := g.refuse[r.URL.Path]; refuse != nil {
		refuse(w)
		return
	}
	answer := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	if r.URL.Path != "/token" && r.URL.Path != "/revoke" && r.Header.Get("Authorization") != "Bearer "+accessToken {
		says(401, `{"error":{"errors":[{"reason":"authError"}]}}`)(w)
		return
	}
	switch r.URL.Path {
	case "/token":
		g.tokens++
		if r.PostFormValue("client_id") != "client" || r.PostFormValue("client_secret") != "client-secret" {
			says(401, `{"error":"invalid_client"}`)(w)
			return
		}
		switch r.PostFormValue("grant_type") {
		case "authorization_code":
			if r.PostFormValue("code") != "good" || r.PostFormValue("redirect_uri") != "https://zaal.example/api/channel/youtube/callback" {
				says(400, `{"error":"invalid_grant"}`)(w)
				return
			}
			answer(map[string]any{"access_token": accessToken, "refresh_token": refreshToken, "scope": g.scope, "expires_in": 3599})
		case "refresh_token":
			if r.PostFormValue("refresh_token") != refreshToken {
				says(400, `{"error":"invalid_grant"}`)(w)
				return
			}
			answer(map[string]any{"access_token": accessToken, "expires_in": 3599})
		}
	case "/revoke":
		g.revoked = append(g.revoked, r.PostFormValue("token"))
	case "/youtube/v3/channels":
		items := []any{}
		if g.channel != "" {
			items = append(items, map[string]any{"id": g.channel, "snippet": map[string]string{"title": "Alice on YouTube"}})
		}
		answer(map[string]any{"items": items})
	case "/youtube/v3/videos":
		items := []any{}
		if g.status != nil {
			items = append(items, map[string]any{"id": r.URL.Query().Get("id"), "status": g.status})
		}
		answer(map[string]any{"items": items})
	case "/upload/youtube/v3/videos":
		var made map[string]map[string]string
		if err := json.NewDecoder(r.Body).Decode(&made); err != nil {
			g.t.Error(err)
		}
		_, _ = fmt.Sscan(r.Header.Get("X-Upload-Content-Length"), &g.size)
		g.made = append(g.made, made)
		w.Header().Set("Location", fmt.Sprintf("%s/put/%s-%d", g.URL, sessionID, len(g.made)))
	default:
		g.put(w, r)
	}
}

func (g *google) put(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != fmt.Sprintf("/put/%s-%d", sessionID, len(g.made)) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	got := g.got[r.URL.Path]
	if r.ContentLength > 0 {
		var from, to, size int
		if _, err := fmt.Sscanf(r.Header.Get("Content-Range"), "bytes %d-%d/%d", &from, &to, &size); err != nil ||
			from != len(got) || size != g.size || int64(to-from+1) != r.ContentLength {
			g.t.Errorf("part %q of %d bytes, with %d of %d there", r.Header.Get("Content-Range"), r.ContentLength, len(got), g.size)
		}
		if g.parts == g.dropAfter {
			g.dropAfter = -1
			panic(http.ErrAbortHandler)
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			g.t.Error(err)
		}
		if during := g.during[g.parts]; during != nil {
			delete(g.during, g.parts)
			if during(r.Context()); r.Context().Err() != nil {
				panic(http.ErrAbortHandler)
			}
		}
		g.parts++
		got = append(got, body...)
		g.got[r.URL.Path] = got
	} else if r.Header.Get("Content-Range") != fmt.Sprintf("bytes */%d", g.size) {
		g.t.Errorf("asks with %q", r.Header.Get("Content-Range"))
	}
	if len(got) == g.size {
		w.WriteHeader(http.StatusCreated)
		_, _ = io.WriteString(w, `{"kind":"youtube#video","id":"video-1"}`)
		return
	}
	if len(got) > 0 {
		w.Header().Set("Range", fmt.Sprintf("bytes=0-%d", len(got)-1))
	}
	w.WriteHeader(http.StatusPermanentRedirect)
}

const youTubePath = "/api/channel/youtube"

// newUploadTest is newManageTest with Google, and a recording that is long enough to be sent.
func newUploadTest(t *testing.T) (*clipTest, *google) {
	t.Helper()
	ct := newManageTest(t)
	clipRecording(ct.m, 20, 20, true, clipStart.Add(80*time.Second))
	g := newGoogle(t)
	if err := ct.h.WithYouTube("client", "client-secret", "https://zaal.example/", bytes.Repeat([]byte{7}, 32)); err != nil {
		t.Fatal(err)
	}
	ct.pointAt(g)
	ct.h.youtube.look = 10 * time.Millisecond
	user := ct.h.user
	// The callback carries a cookie of its own beside the session's.
	ct.h.user = func(r *http.Request) (*auth.User, error) {
		session, _, _ := strings.Cut(r.Header.Get("Cookie"), "; ")
		r = r.Clone(r.Context())
		r.Header.Set("Cookie", session)
		return user(r)
	}
	return ct, g
}

func (ct *clipTest) pointAt(g *google) {
	ct.h.youtube.accounts, ct.h.youtube.tokens, ct.h.youtube.api = g.URL, g.URL, g.URL
	ct.h.youtube.chunk = 1 << 10
}

// callback asks for a link and comes back from Google with this query, whose %s is the state.
func (ct *clipTest) callback(t *testing.T, who, query string) string {
	t.Helper()
	w := ct.as("owner", http.MethodPost, youTubePath+"/link", "")
	var link struct{ URL string }
	if err := json.Unmarshal(w.Body.Bytes(), &link); w.Code != http.StatusOK || err != nil {
		t.Fatalf("link: %d %s %v", w.Code, w.Body, err)
	}
	page, err := url.Parse(link.URL)
	if err != nil {
		t.Fatal(err)
	}
	q := page.Query()
	if q.Get("access_type") != "offline" || q.Get("prompt") != "consent" || q.Get("redirect_uri") != "https://zaal.example/api/channel/youtube/callback" {
		t.Errorf("asks for %v", q)
	}
	cookie := w.Result().Cookies()[0]
	if cookie.Name != linkCookie || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteLaxMode || cookie.Value != q.Get("state") {
		t.Errorf("cookie %+v, state %q", cookie, q.Get("state"))
	}
	req := httptest.NewRequest(http.MethodGet, youTubePath+"/callback?"+strings.ReplaceAll(query, "STATE", q.Get("state")), nil)
	req.Header.Set("Cookie", "__Host-session="+who+"; "+linkCookie+"="+cookie.Value)
	back := httptest.NewRecorder()
	ct.mux.ServeHTTP(back, req)
	to := back.Header().Get("Location")
	outcome, ok := strings.CutPrefix(to, "/desk?youtube=")
	outcome, end := strings.CutSuffix(outcome, "#recordings")
	if back.Code != http.StatusSeeOther || !ok || !end {
		t.Fatalf("back: %d to %q", back.Code, to)
	}
	return outcome
}

func (ct *clipTest) linkUp(t *testing.T) {
	t.Helper()
	if outcome := ct.callback(t, "owner", "state=STATE&code=good"); outcome != "linked" {
		t.Fatalf("link: %s", outcome)
	}
}

// youTube reads the owner's settings, after sending a request with body if method is not GET.
func (ct *clipTest) youTube(t *testing.T, method, body string) uploadSettings {
	t.Helper()
	w := ct.as("owner", method, youTubePath, body)
	var got uploadSettings
	if err := json.Unmarshal(w.Body.Bytes(), &got); w.Code != http.StatusOK || err != nil {
		t.Fatalf("%s %s: %d %s %v", method, body, w.Code, w.Body, err)
	}
	return got
}

// run does what the job does each minute, at a time, and returns the recording's upload.
func (ct *clipTest) run(t *testing.T, after time.Duration) uploadState {
	t.Helper()
	ct.now = ct.now.Add(after)
	ctx := context.Background()
	if err := ct.h.queueUploads(ctx, map[string]bool{}); err != nil {
		t.Fatal(err)
	}
	for more := true; more; {
		var err error
		if more, err = ct.h.uploadNext(ctx); err != nil {
			t.Fatal(err)
		}
	}
	return ct.youTube(t, http.MethodGet, "").Uploads[rec]
}

func (ct *clipTest) send(t *testing.T) uploadState {
	t.Helper()
	ct.status(t, "owner", http.MethodPost, recordingPath+"/youtube", "", http.StatusAccepted)
	return ct.run(t, 0)
}

func TestLinksAChannel(t *testing.T) {
	ct, g := newUploadTest(t)
	if got := ct.youTube(t, http.MethodGet, ""); !got.Available || got.Channel != nil || got.Auto || got.Privacy != "private" {
		t.Fatalf("before: %+v", got)
	}
	ct.status(t, "owner", http.MethodPatch, youTubePath, `{"auto":true}`, http.StatusConflict)
	ct.status(t, "owner", http.MethodPost, recordingPath+"/youtube", "", http.StatusConflict)

	for query, want := range map[string]string{
		"state=STATE&error=access_denied": "refused",
		"state=another&code=good":         "expired",
		"code=good":                       "expired",
		"state=STATE&code=bad":            "failed",
	} {
		if got := ct.callback(t, "owner", query); got != want {
			t.Errorf("%s: %s, want %s", query, got, want)
		}
	}
	if got := ct.callback(t, "", "state=STATE&code=good"); got != "expired" {
		t.Errorf("signed out: %s", got)
	}
	g.scope = uploadScope
	if got := ct.callback(t, "owner", "state=STATE&code=good"); got != "scopes" || len(g.revoked) != 1 {
		t.Errorf("half allowed: %s, %d revoked", got, len(g.revoked))
	}
	g.scope += " " + readScope
	g.channel = ""
	if got := ct.callback(t, "owner", "state=STATE&code=good"); got != "no-channel" || len(g.revoked) != 2 {
		t.Errorf("no channel: %s, %d revoked", got, len(g.revoked))
	}
	if got := ct.youTube(t, http.MethodGet, ""); got.Channel != nil {
		t.Fatalf("linked by one of those: %+v", got)
	}

	g.channel = "UCalice"
	ct.linkUp(t)
	got := ct.youTube(t, http.MethodGet, "")
	if got.Channel == nil || *got.Channel != (uploadChannel{"UCalice", "Alice on YouTube"}) || got.Auto || got.Privacy != "private" {
		t.Fatalf("linked: %+v", got)
	}
	var sealed []byte
	if err := ct.pool.QueryRow(context.Background(), "SELECT sealed_token FROM youtube_links").Scan(&sealed); err != nil ||
		bytes.Contains(sealed, []byte(refreshToken)) {
		t.Errorf("the token is stored as it is, or: %v", err)
	}
	for _, body := range []string{`{}`, `{"privacy":"friends"}`, `{`} {
		ct.status(t, "owner", http.MethodPatch, youTubePath, body, http.StatusBadRequest)
	}
	if got := ct.youTube(t, http.MethodPatch, `{"auto":true,"privacy":"unlisted"}`); !got.Auto || got.Privacy != "unlisted" {
		t.Errorf("changed: %+v", got)
	}
	if got := ct.youTube(t, http.MethodPatch, `{"auto":false}`); got.Auto || got.Privacy != "unlisted" {
		t.Errorf("changed again: %+v", got)
	}
	if got := ct.youTube(t, http.MethodDelete, ""); got.Channel != nil || len(g.revoked) != 3 || g.revoked[2] != refreshToken {
		t.Errorf("unlinked: %+v, revoked %d", got, len(g.revoked))
	}
}

func TestOnlyStreamersUpload(t *testing.T) {
	ct, _ := newUploadTest(t)
	for who, code := range map[string]int{"": 401, "x": 403} {
		ct.status(t, who, http.MethodGet, youTubePath, "", code)
		ct.status(t, who, http.MethodPatch, youTubePath, `{"auto":true}`, code)
		ct.status(t, who, http.MethodDelete, youTubePath, "", code)
		ct.status(t, who, http.MethodPost, youTubePath+"/link", "", code)
		ct.status(t, who, http.MethodPost, recordingPath+"/youtube", "", code)
	}
	ct.status(t, "admin", http.MethodPost, recordingPath+"/youtube", "", http.StatusForbidden)

	ct.h.youtube = nil
	if got := ct.youTube(t, http.MethodGet, ""); got.Available {
		t.Errorf("not configured: %+v", got)
	}
	ct.status(t, "owner", http.MethodPost, youTubePath+"/link", "", http.StatusServiceUnavailable)
	ct.status(t, "owner", http.MethodPost, recordingPath+"/youtube", "", http.StatusServiceUnavailable)
}

func TestSendsARecording(t *testing.T) {
	var logged bytes.Buffer
	log.SetOutput(&logged)
	defer log.SetOutput(os.Stderr)
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	ct.youTube(t, http.MethodPatch, `{"privacy":"unlisted"}`)
	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"title":"Speedrun <3 of `+strings.Repeat("🎮", 60)+`"}`, http.StatusNoContent)
	ct.status(t, "owner", http.MethodGet, downloadPath, "", http.StatusOK)

	if got := ct.send(t); got.State != "processing" || got.Percent != 100 || got.URL != "https://www.youtube.com/watch?v=video-1" {
		t.Fatalf("sent: %+v", got)
	}
	file := ct.as("owner", http.MethodGet, downloadPath, "").Body.Bytes()
	if !bytes.Equal(g.got["/put/"+sessionID+"-1"], file) || g.parts != (len(file)+1023)/1024 {
		t.Errorf("YouTube got %d bytes in %d parts, not the %d of the download", len(g.got["/put/"+sessionID+"-1"]), g.parts, len(file))
	}
	made := g.made[0]
	if made["status"]["privacyStatus"] != "unlisted" || made["snippet"]["title"] != "Speedrun 3 of "+strings.Repeat("🎮", 43) {
		t.Errorf("made %v", made)
	}
	if want := "Streamed live on Zaal on " + clipStart.Format("2 January 2006") + ": https://zaal.example/watch/alice"; made["snippet"]["description"] != want {
		t.Errorf("described as %q, want %q", made["snippet"]["description"], want)
	}
	ct.status(t, "owner", http.MethodPost, recordingPath+"/youtube", "", http.StatusConflict)

	g.status = map[string]string{"uploadStatus": "uploaded"}
	if got := ct.run(t, time.Minute); got.State != "processing" || got.Note != "" {
		t.Errorf("while YouTube works on it: %+v", got)
	}
	g.status = map[string]string{"uploadStatus": "processed"}
	if got := ct.run(t, time.Minute); got.State != "done" || got.URL == "" {
		t.Errorf("done: %+v", got)
	}
	if len(g.made) != 1 {
		t.Errorf("made %d videos", len(g.made))
	}
	for _, secret := range []string{refreshToken, accessToken, sessionID, "client-secret", "good"} {
		if strings.Contains(logged.String(), secret) {
			t.Errorf("logged %q", secret)
		}
	}
}

func TestSendsByItselfWhatEndsAfterItWasTurnedOn(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	ct.youTube(t, http.MethodPatch, `{"auto":true}`)
	turnedOn := ct.now
	if got := ct.run(t, time.Minute); got != (uploadState{}) {
		t.Fatalf("one from before: %+v", got)
	}
	// One that failed to start, one hidden, one still going on, and one that counts.
	short, hidden, live, counts := "20260201T000000Z", "20260202T000000Z", "20260203T000000Z", "20260204T000000Z"
	for _, id := range []string{hidden, counts} {
		ct.record(id, turnedOn.Add(time.Hour))
	}
	ct.record(live, turnedOn.Add(time.Hour+settled))
	clipRecording(ct.m, 4, 4, true, turnedOn.Add(time.Hour))
	ct.record(short, turnedOn.Add(time.Hour))
	index := "rec/alice.hang/" + live + "/source/index.json"
	ct.m.objects[index] = bytes.Replace(ct.m.objects[index], []byte(`"ended":true`), []byte(`"ended":false`), 1)
	ct.now = turnedOn.Add(time.Hour)
	ct.h.forget("alice.hang", rec)
	ct.status(t, "owner", http.MethodPatch, "/api/vods/alice.hang/"+hidden, `{"hidden":true}`, http.StatusNoContent)
	delete(ct.m.objects, "rec/alice.hang/"+rec+"/source/index.json")

	ct.run(t, settled-time.Second)
	if uploads := ct.youTube(t, http.MethodGet, "").Uploads; len(uploads) != 0 {
		t.Errorf("too early: %+v", uploads)
	}
	ct.run(t, time.Second)
	uploads := ct.youTube(t, http.MethodGet, "").Uploads
	if len(uploads) != 1 || uploads[counts].State != "processing" || len(g.made) != 1 {
		t.Errorf("sent %+v", uploads)
	}
	ct.run(t, settled)
	if uploads := ct.youTube(t, http.MethodGet, "").Uploads; len(uploads) != 2 || uploads[live].State == "" {
		t.Errorf("after it ended: %+v", uploads)
	}
}

func TestAnUploadGoesOnWhereItStopped(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	g.dropAfter = 2
	if got := ct.send(t); got.State != "waiting" || got.Percent == 0 {
		t.Fatalf("after a lost connection: %+v", got)
	}
	// A restart, with nothing in memory.
	ct.h.forget("alice.hang", rec)
	if got := ct.run(t, time.Minute); got.State != "processing" {
		t.Fatalf("carried on: %+v", got)
	}
	file := ct.as("owner", http.MethodGet, downloadPath, "").Body.Bytes()
	if len(g.made) != 1 || !bytes.Equal(g.got["/put/"+sessionID+"-1"], file) {
		t.Errorf("%d uploads, %d bytes of %d", len(g.made), len(g.got["/put/"+sessionID+"-1"]), len(file))
	}
}

func TestAnUploadStartsAgain(t *testing.T) {
	for name, change := range map[string]func(*clipTest, *google){
		"its address expired": func(_ *clipTest, g *google) { g.refuse["/put/"+sessionID+"-1"] = says(404, "") },
		"the file changed":    func(ct *clipTest, _ *google) { clipRecording(ct.m, 19, 19, true, clipStart.Add(80*time.Second)) },
	} {
		t.Run(name, func(t *testing.T) {
			ct, g := newUploadTest(t)
			ct.linkUp(t)
			g.dropAfter = 2
			ct.send(t)
			change(ct, g)
			ct.h.forget("alice.hang", rec)
			if got := ct.run(t, time.Minute); got.State != "processing" || len(g.made) != 2 || len(g.got["/put/"+sessionID+"-2"]) != g.size {
				t.Errorf("%+v after %d uploads", got, len(g.made))
			}
		})
	}
}

func TestRefusedUploads(t *testing.T) {
	const begin = "/upload/youtube/v3/videos"
	for name, c := range map[string]struct {
		path   string
		refuse func(http.ResponseWriter)
		state  string
		note   string
		after  time.Duration
	}{
		"over Zaal's quota":      {begin, says(403, reason("quotaExceeded")), "waiting", "waits its turn", time.Hour},
		"over the channel's":     {begin, says(400, reason("uploadLimitExceeded")), "waiting", "daily limit", 3 * time.Hour},
		"YouTube is down":        {begin, says(503, "<html>"), "waiting", "", time.Minute},
		"the client's secret":    {"/token", says(401, `{"error":"invalid_client"}`), "waiting", "", time.Minute},
		"the channel may not":    {begin, says(403, reason("forbidden")), "failed", "YouTube Studio", 0},
		"something unknown":      {begin, says(400, reason("invalidCategoryId")), "failed", "HTTP 400 invalidCategoryId", 0},
		"refused while it sends": {"/put/" + sessionID + "-1", says(400, reason("badContent")), "failed", "badContent", 0},
	} {
		t.Run(name, func(t *testing.T) {
			ct, g := newUploadTest(t)
			ct.linkUp(t)
			g.refuse[c.path] = c.refuse
			got := ct.send(t)
			if got.State != c.state || !strings.Contains(got.Note, c.note) || (c.note == "") != (got.Note == "") {
				t.Fatalf("%+v", got)
			}
			delete(g.refuse, c.path)
			if c.after > 0 {
				if got := ct.run(t, c.after-time.Second); got.State != "waiting" {
					t.Errorf("too early: %+v", got)
				}
				if got := ct.run(t, time.Second); got.State != "processing" || got.Note != "" {
					t.Errorf("tried again: %+v", got)
				}
				return
			}
			if got := ct.run(t, 24*time.Hour); got.State != "failed" {
				t.Errorf("tried again by itself: %+v", got)
			}
			if got := ct.send(t); got.State != "processing" || got.Note != "" {
				t.Errorf("sent again: %+v", got)
			}
		})
	}
}

func TestVideosThatYouTubeCannotUse(t *testing.T) {
	for note, status := range map[string]map[string]string{
		"youtube.com/verify":    {"uploadStatus": "rejected", "rejectionReason": "length"},
		"rejected, duplicate":   {"uploadStatus": "rejected", "rejectionReason": "duplicate"},
		"failed, codec":         {"uploadStatus": "failed", "failureReason": "codec"},
		"no longer on YouTube.": nil,
	} {
		ct, g := newUploadTest(t)
		ct.linkUp(t)
		ct.send(t)
		g.status = status
		if got := ct.run(t, time.Minute); got.State != "failed" || !strings.Contains(got.Note, note) {
			t.Errorf("%v: %+v", status, got)
		}
	}
}

func TestARevokedLinkWaitsForAnother(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	ct.youTube(t, http.MethodPatch, `{"auto":true,"privacy":"public"}`)
	g.refuse["/token"] = says(400, `{"error":"invalid_grant","error_description":"Token has been expired or revoked."}`)
	if got := ct.send(t); got.State != "waiting" {
		t.Fatalf("%+v", got)
	}
	if got := ct.youTube(t, http.MethodGet, ""); !strings.Contains(got.Problem, "Link your channel again") {
		t.Errorf("%+v", got)
	}
	ct.record("20260204T000000Z", ct.now)
	ct.status(t, "owner", http.MethodPost, "/api/vods/alice.hang/20260204T000000Z/youtube", "", http.StatusConflict)
	delete(g.refuse, "/token")
	asked := g.tokens
	if ct.run(t, day); g.tokens != asked {
		t.Error("still asks for the dead link")
	}
	ct.linkUp(t)
	if got := ct.run(t, 0); got.State != "processing" {
		t.Errorf("after linking again: %+v", got)
	}
	got := ct.youTube(t, http.MethodGet, "")
	if got.Problem != "" || !got.Auto || got.Privacy != "public" || len(got.Uploads) != 2 {
		t.Errorf("after linking again: %+v", got)
	}
}

func TestAnotherChannelStartsAgain(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	g.dropAfter = 2
	ct.send(t)
	g.channel = "UCother"
	ct.linkUp(t)
	if got := ct.run(t, 0); got.State != "processing" || len(g.made) != 2 {
		t.Errorf("%+v, %d uploads", got, len(g.made))
	}
	g.channel = "UCalice"
	ct.linkUp(t)
	// The link now cannot ask about a private video of the other one.
	if got := ct.run(t, time.Minute); got.State != "done" {
		t.Errorf("sent to the other: %+v", got)
	}
}

func TestTakenBackUploads(t *testing.T) {
	for name, take := range map[string]func(*testing.T, *clipTest){
		"unlinked": func(t *testing.T, ct *clipTest) { ct.youTube(t, http.MethodDelete, "") },
		"hidden": func(t *testing.T, ct *clipTest) {
			ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":true}`, http.StatusNoContent)
		},
		"deleted": func(t *testing.T, ct *clipTest) {
			ct.status(t, "owner", http.MethodDelete, recordingPath, "", http.StatusNoContent)
		},
	} {
		t.Run(name, func(t *testing.T) {
			ct, g := newUploadTest(t)
			ct.linkUp(t)
			ct.youTube(t, http.MethodPatch, `{"auto":true}`)
			g.dropAfter = 2
			if got := ct.send(t); got.State != "waiting" {
				t.Fatalf("%+v", got)
			}
			take(t, ct)
			if got := ct.run(t, time.Hour); got != (uploadState{}) || g.parts != 2 {
				t.Errorf("%+v after %d parts", got, g.parts)
			}
		})
	}
}

// waitFor waits until YouTube's part is cut off.
func waitFor(t *testing.T, part context.Context) {
	select {
	case <-part.Done():
	case <-time.After(10 * time.Second):
		t.Error("goes on with the part")
	}
}

func TestChangesWhileAPartIsSent(t *testing.T) {
	const byItself = "20260204T000000Z"
	for name, c := range map[string]struct {
		change func(*testing.T, *clipTest, *google)
		// privacy is what the video is made with after the change, if it still goes.
		privacy string
	}{
		"hidden": {change: func(t *testing.T, ct *clipTest, _ *google) {
			ct.status(t, "owner", http.MethodPatch, "/api/vods/alice.hang/"+byItself, `{"hidden":true}`, http.StatusNoContent)
		}},
		"deleted": {change: func(t *testing.T, ct *clipTest, _ *google) {
			ct.status(t, "owner", http.MethodDelete, "/api/vods/alice.hang/"+byItself, "", http.StatusNoContent)
		}},
		"unlinked":      {change: func(t *testing.T, ct *clipTest, _ *google) { ct.youTube(t, http.MethodDelete, "") }},
		"turned off":    {change: func(t *testing.T, ct *clipTest, _ *google) { ct.youTube(t, http.MethodPatch, `{"auto":false}`) }},
		"other privacy": {func(t *testing.T, ct *clipTest, _ *google) { ct.youTube(t, http.MethodPatch, `{"privacy":"private"}`) }, "private"},
		"other channel": {func(t *testing.T, ct *clipTest, g *google) {
			g.channel = "UCother"
			ct.linkUp(t)
		}, "public"},
	} {
		t.Run(name, func(t *testing.T) {
			ct, g := newUploadTest(t)
			ct.linkUp(t)
			ct.youTube(t, http.MethodPatch, `{"auto":true,"privacy":"public"}`)
			ct.record(byItself, ct.now)
			// The last part, which would make a video of it.
			file := ct.as("owner", http.MethodGet, "/api/vods/alice.hang/"+byItself+"/download.mp4", "").Body.Len()
			g.during = map[int]func(context.Context){(file+1023)/1024 - 1: func(part context.Context) {
				c.change(t, ct, g)
				waitFor(t, part)
			}}
			ct.run(t, settled)
			got := ct.youTube(t, http.MethodGet, "").Uploads[byItself]
			if len(g.during) != 0 {
				t.Fatalf("not sent: %+v", got)
			}
			if c.privacy == "" {
				if got != (uploadState{}) || len(g.made) != 1 {
					t.Errorf("%+v after %d uploads", got, len(g.made))
				}
				return
			}
			if got.State != "processing" || len(g.made) != 2 || g.made[1]["status"]["privacyStatus"] != c.privacy {
				t.Errorf("%+v, made %v", got, g.made)
			}
		})
	}
}

// changingStore runs change once, as a recording's index is looked at.
type changingStore struct {
	*memStore
	change func()
}

func (s *changingStore) Head(ctx context.Context, key string) (http.Header, error) {
	if change := s.change; change != nil && strings.HasSuffix(key, "/source/index.json") {
		s.change = nil
		change()
	}
	return s.memStore.Head(ctx, key)
}

func TestChangesJustBeforeItIsQueued(t *testing.T) {
	for name, c := range map[string]struct {
		change func(*testing.T, *clipTest)
		// privacy is what the video is made with after the change, if it still goes.
		privacy string
	}{
		"hidden": {change: func(t *testing.T, ct *clipTest) {
			ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":true}`, http.StatusNoContent)
		}},
		"deleted": {change: func(t *testing.T, ct *clipTest) {
			ct.status(t, "owner", http.MethodDelete, recordingPath, "", http.StatusNoContent)
		}},
		"unlinked":      {change: func(t *testing.T, ct *clipTest) { ct.youTube(t, http.MethodDelete, "") }},
		"turned off":    {change: func(t *testing.T, ct *clipTest) { ct.youTube(t, http.MethodPatch, `{"auto":false}`) }},
		"other privacy": {func(t *testing.T, ct *clipTest) { ct.youTube(t, http.MethodPatch, `{"privacy":"private"}`) }, "private"},
	} {
		t.Run(name, func(t *testing.T) {
			ct, g := newUploadTest(t)
			ct.linkUp(t)
			ct.youTube(t, http.MethodPatch, `{"auto":true,"privacy":"public"}`)
			clipRecording(ct.m, 20, 20, true, ct.now)
			ct.now = ct.now.Add(settled)
			store := &changingStore{memStore: ct.m}
			store.change = func() { c.change(t, ct) }
			ct.h.store = store
			ctx := context.Background()
			// What a deletion leaves to do in the background may take the index away first.
			if err := ct.h.queueUploads(ctx, map[string]bool{}); err != nil && name != "deleted" {
				t.Fatal(err)
			}
			if store.change != nil {
				t.Fatal("not looked at")
			}
			if _, err := ct.h.uploadNext(ctx); err != nil {
				t.Fatal(err)
			}
			if c.privacy == "" && len(g.made) != 0 {
				t.Errorf("sent: %v", g.made)
			}
			if c.privacy != "" && (len(g.made) != 1 || g.made[0]["status"]["privacyStatus"] != c.privacy) {
				t.Errorf("made %v", g.made)
			}
		})
	}
}

func TestTakenBackStaysTakenBack(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	ct.youTube(t, http.MethodPatch, `{"auto":true,"privacy":"public"}`)
	clipRecording(ct.m, 20, 20, true, ct.now)
	g.dropAfter = 2
	if got := ct.run(t, settled); got.State != "waiting" {
		t.Fatalf("%+v", got)
	}
	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":true}`, http.StatusNoContent)
	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":false}`, http.StatusNoContent)
	if got := ct.run(t, time.Hour); got != (uploadState{}) || len(g.made) != 1 {
		t.Errorf("shown again: %+v after %d uploads", got, len(g.made))
	}
	ct.youTube(t, http.MethodPatch, `{"privacy":"private"}`)
	if got := ct.send(t); got.State != "processing" || len(g.made) != 2 || g.made[1]["status"]["privacyStatus"] != "private" {
		t.Errorf("asked for: %+v, made %v", got, g.made)
	}
}

func TestTakenBackTooLate(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.h.youtube.look = time.Hour
	ct.linkUp(t)
	file := ct.as("owner", http.MethodGet, downloadPath, "").Body.Len()
	g.during = map[int]func(context.Context){(file+1023)/1024 - 1: func(context.Context) {
		ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":true}`, http.StatusNoContent)
	}}
	if got := ct.send(t); got.State != "done" || got.URL == "" || !strings.Contains(got.Note, "changed your mind") {
		t.Errorf("%+v", got)
	}
}

func TestChoicesCountForWhatWaits(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	ct.youTube(t, http.MethodPatch, `{"auto":true,"privacy":"public"}`)
	byItself := "20260204T000000Z"
	ct.record(byItself, ct.now)
	g.refuse["/upload/youtube/v3/videos"] = says(403, reason("quotaExceeded"))
	ct.send(t)
	ct.run(t, settled)
	if uploads := ct.youTube(t, http.MethodGet, "").Uploads; len(uploads) != 2 {
		t.Fatalf("%+v", uploads)
	}
	if uploads := ct.youTube(t, http.MethodPatch, `{"auto":false,"privacy":"unlisted"}`).Uploads; len(uploads) != 1 || uploads[rec].State != "waiting" {
		t.Errorf("turned off: %+v", uploads)
	}
	delete(g.refuse, "/upload/youtube/v3/videos")
	if got := ct.run(t, time.Hour); got.State != "processing" || len(g.made) != 1 || g.made[0]["status"]["privacyStatus"] != "unlisted" {
		t.Errorf("%+v, made %v", got, g.made)
	}
}

func TestSendsAllOfARecordingThatWentOn(t *testing.T) {
	id := "20260204T000000Z"
	path := "/api/vods/alice.hang/" + id
	for name, c := range map[string]struct {
		// before is how many segments there were when the recorder stopped, for longer than
		// staleAfter. Then it went on with the same recording.
		before int
		byHand bool
	}{"by itself": {4, false}, "by hand": {16, true}} {
		t.Run(name, func(t *testing.T) {
			ct, g := newUploadTest(t)
			ct.linkUp(t)
			ct.youTube(t, http.MethodPatch, fmt.Sprintf(`{"auto":%t}`, !c.byHand))
			clipRecording(ct.m, 20, c.before, false, ct.now)
			ct.record(id, ct.now)
			ct.now = ct.now.Add(2 * staleAfter)
			part := ct.as("owner", http.MethodGet, path+"/download.mp4", "").Body.Len()
			clipRecording(ct.m, 20, 20, true, ct.now)
			ct.record(id, ct.now)
			ct.run(t, settled-time.Second)
			if len(g.made) != 0 {
				t.Fatal("sent before the recorder was done")
			}
			if c.byHand {
				ct.status(t, "owner", http.MethodPost, path+"/youtube", "", http.StatusAccepted)
			}
			ct.run(t, time.Second)
			if whole := ct.as("owner", http.MethodGet, path+"/download.mp4", "").Body.Len(); whole <= part || g.size != whole {
				t.Errorf("sent %d bytes of %d, with %d before it went on", g.size, whole, part)
			}
		})
	}
}

func TestLinkedAgainWhileThePartIsSent(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	put := "/put/" + sessionID + "-1"
	g.during = map[int]func(context.Context){1: func(context.Context) {
		ct.linkUp(t)
		// Google ends what the link before gave.
		g.refuse[put] = func(w http.ResponseWriter) {
			delete(g.refuse, put)
			says(401, `{"error":{"errors":[{"reason":"authError"}]}}`)(w)
		}
	}}
	if got := ct.send(t); got.State != "processing" || ct.youTube(t, http.MethodGet, "").Problem != "" {
		t.Errorf("%+v, %+v", got, ct.youTube(t, http.MethodGet, ""))
	}
}

func TestGivesUpAfterTwoDays(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	const begin = "/upload/youtube/v3/videos"
	g.refuse[begin] = says(403, reason("quotaExceeded"))
	ct.send(t)
	for range 2 * mostTries {
		if got := ct.run(t, time.Hour); got.State != "waiting" {
			t.Fatalf("gave up on a limit: %+v", got)
		}
	}
	g.refuse[begin] = says(503, "")
	start := ct.now
	for got := ct.run(t, time.Hour); got.State != "failed"; got = ct.run(t, time.Hour) {
		if ct.now.Sub(start) > 3*day {
			t.Fatalf("still trying: %+v", got)
		}
	}
	if tried := ct.now.Sub(start); tried < 2*day {
		t.Errorf("gave up after %v", tried)
	}
	delete(g.refuse, begin)
	if got := ct.send(t); got.State != "processing" {
		t.Errorf("sent again: %+v", got)
	}
}

func TestRetentionWaitsForAnUpload(t *testing.T) {
	ct, g := newUploadTest(t)
	ct.linkUp(t)
	ct.retention(t, `{"days":7}`)
	g.refuse["/upload/youtube/v3/videos"] = says(403, reason("quotaExceeded"))
	ct.send(t)
	if !ct.expireAt(t, ct.now.Add(8*day)) {
		t.Fatal("deleted before it was sent")
	}
	if soon := ct.retention(t, "").Soon; len(soon) != 1 {
		t.Errorf("not sent, and not said to go: %+v", soon)
	}
	delete(g.refuse, "/upload/youtube/v3/videos")
	ct.run(t, 0)
	if !ct.expireAt(t, ct.now) {
		t.Fatal("deleted before YouTube said that it can use it")
	}
	if got := ct.run(t, time.Minute); got.State != "done" {
		t.Fatalf("%+v", got)
	}
	if soon := ct.retention(t, "").Soon; len(soon) != 0 {
		t.Errorf("YouTube has it: %+v", soon)
	}
	if ct.expireAt(t, ct.now) {
		t.Error("kept after it was sent")
	}
}

func TestLinksNeedTheirKey(t *testing.T) {
	ct, _ := newUploadTest(t)
	ct.linkUp(t)
	old := *ct.h.youtube
	if err := ct.h.WithYouTube("client", "client-secret", "https://zaal.example", bytes.Repeat([]byte{8}, 32)); err != nil {
		t.Fatal(err)
	}
	ct.h.youtube.accounts, ct.h.youtube.tokens, ct.h.youtube.api, ct.h.youtube.chunk = old.accounts, old.tokens, old.api, old.chunk
	ct.send(t)
	if got := ct.youTube(t, http.MethodGet, ""); got.Problem == "" {
		t.Errorf("with another key: %+v", got)
	}
	for name, err := range map[string]error{
		"no secret": ct.h.WithYouTube("client", "", "https://zaal.example", bytes.Repeat([]byte{8}, 32)),
		"no key":    ct.h.WithYouTube("client", "client-secret", "https://zaal.example", nil),
	} {
		if err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestDeletedAsItIsQueued(t *testing.T) {
	ct, _ := newUploadTest(t)
	ct.linkUp(t)
	ctx := context.Background()
	var user string
	if err := ct.pool.QueryRow(ctx, "SELECT user_id FROM youtube_links").Scan(&user); err != nil {
		t.Fatal(err)
	}
	// Retention takes it between the request's first look and this.
	if marked, err := ct.h.markDeleted(ctx, "alice.hang", rec, true); !marked || err != nil {
		t.Fatal(marked, err)
	}
	if err := ct.h.queueOne(ctx, user, "alice.hang", rec); err != errNoRecording {
		t.Errorf("queued: %v", err)
	}
}
