package extract

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/pgtest"
	"github.com/subculture-collective/zaal/control/vod"
)

var databases = pgtest.NewTemplate(auth.Migrate, vod.Migrate)

func TestMain(m *testing.M) { databases.Run(m) }

type fixture func(*http.Request) *http.Response

func (f fixture) RoundTrip(req *http.Request) (*http.Response, error) {
	resp := f(req)
	resp.Request = req
	return resp, nil
}

func reply(contentType, body string) *http.Response {
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {contentType}}, Body: io.NopCloser(strings.NewReader(body))}
}

const origin = "https://zaal.example"

func reader(t *testing.T, key string, f fixture) *Extractor {
	t.Helper()
	e, err := New(nil, origin, key)
	if err != nil {
		t.Fatal(err)
	}
	e.client.Transport = f
	return e
}

func TestRemoteKinds(t *testing.T) {
	const page = `<html><head><title>Site</title><meta property="og:title" content="Evening &amp; news">
		<meta property="og:image" content="/poster.jpg"><meta property="og:description" content="A roundup"></head>
		<body><nav>Ignore navigation</nav><article><p>Our lead story is here. This is the first paragraph of the story, with more context about the news.</p>
		<p>The second paragraph gives further details, with quotes and background.</p></article><script>ignore()</script></body></html>`
	const video = `{"title":"Night shift","author_name":"Station","thumbnail_url":"https://img.example/1"}`
	for _, tc := range []struct{ kind, raw, endpoint, body, title, text string }{
		{"article", "https://news.example/story", "", page, "Evening & news", "Our lead story"},
		{"youtube", "https://youtu.be/abcdefghijk", "www.youtube.com", video, "Night shift", ""},
		{"youtube_short", "https://youtube.com/shorts/abcdefghijk", "www.youtube.com", video, "Night shift", ""},
		{"youtube_playlist", "https://youtube.com/playlist?list=PL123", "www.youtube.com", video, "Night shift", ""},
		{"twitter", "https://x.com/reporter/status/45", "publish.twitter.com", `{"author_name":"Reporter","html":"<blockquote><p>A &amp; B</p><script>ignore()</script></blockquote><script>ignore()</script>"}`, "A & B", "A & B"},
		{"tiktok", "https://www.tiktok.com/@sam/video/1", "www.tiktok.com", `{"title":"A dance","author_name":"Sam"}`, "A dance", "A dance"},
		{"reddit", "https://old.reddit.com/r/art/comments/abc", "www.reddit.com", `{"title":"Still life","html":"<blockquote>Oil painting</blockquote>"}`, "Still life", "Oil painting"},
		{"instagram", "https://instagram.com/reel/abc/", "", page, "Evening & news", ""},
		{"twitch_clip", "https://clips.twitch.tv/Slug", "", page, "Evening & news", ""},
		{"twitch_vod", "https://www.twitch.tv/videos/123", "", page, "Evening & news", ""},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			calls := 0
			e := reader(t, "", func(r *http.Request) *http.Response {
				calls++
				if tc.endpoint == "" {
					if r.URL.String() != tc.raw {
						t.Fatal(r.URL)
					}
					return reply("text/html; charset=utf-8", tc.body)
				}
				if r.URL.Host != tc.endpoint || r.URL.Path != "/oembed" || r.URL.Query().Get("url") != tc.raw {
					t.Fatal(r.URL)
				}
				return reply("application/json", tc.body)
			})
			m, err := e.Extract(t.Context(), tc.raw)
			if err != nil || calls != 1 || m.Kind != tc.kind || m.Title != tc.title || !strings.Contains(m.Text, tc.text) || strings.Contains(m.Text, "ignore") || strings.Contains(m.Text, "Ignore") {
				t.Fatalf("got %+v, %v (%d calls)", m, err, calls)
			}
			if tc.endpoint == "" && (m.Description != "A roundup" || m.Thumbnail != "https://"+m.Publisher+"/poster.jpg") {
				t.Fatal(m)
			}
			if tc.body == video && (m.Author != "Station" || m.Thumbnail != "https://img.example/1") {
				t.Fatal(m)
			}
		})
	}
}

func TestDetect(t *testing.T) {
	e := reader(t, "", func(*http.Request) *http.Response { t.Fatal("unexpected fetch"); return nil })
	for raw, want := range map[string]string{
		"https://www.twitch.tv/sam/clip/Hello":               "twitch_clip",
		"https://m.youtube.com/watch?v=abcdefghijk&list=PL1": "youtube",
		"https://youtube.com.evil.example/watch?v=abc":       "article",
		"https://i.redd.it/image.png":                        "article",
		"https://twitter.com/u/status/1":                     "twitter",
		origin + "/vod.html?broadcast=s.hang&recording=id":   "zaal_recording",
		origin + "/watch/sam/recordings/20261201T000000Z":    "zaal_recording",
		origin + "/watch/sam":                                "article",
		"https://zaal.example:443/clip.html?id=abc":          "zaal_clip",
		"https://zaal.example:443/clips/abc":                 "zaal_clip",
		"https://zaal.example:9443/clip.html?id=abc":         "article",
		"https://other.example/clip.html?id=a":               "article",
	} {
		if got, err := e.Detect(raw); err != nil || got != want {
			t.Errorf("%s: %s %v", raw, got, err)
		}
	}
	for _, raw := range []string{"file:///etc/hosts", "https://u@news.example", "/clip.html?id=a"} {
		if _, err := e.Extract(t.Context(), raw); err == nil {
			t.Error(raw)
		}
	}
}

func TestYouTube(t *testing.T) {
	for _, redirect := range []bool{false, true} {
		e := reader(t, "fixture", func(r *http.Request) *http.Response {
			api := r.URL.Host == "www.googleapis.com"
			if api != (r.Header.Get("X-Goog-Api-Key") == "fixture") || strings.Contains(r.URL.String(), "fixture") {
				t.Fatal("incorrect key handling")
			}
			switch r.URL.Host + r.URL.Path {
			case "www.youtube.com/oembed":
				return reply("application/json", `{"title":"Fallback"}`)
			case "www.googleapis.com/youtube/v3/videos":
				if r.URL.Query().Get("id") != "abcdefghijk" {
					t.Fatal(r.URL)
				}
				if redirect {
					resp := reply("text/plain", "")
					resp.StatusCode = 302
					resp.Header.Set("Location", "https://other.example")
					return resp
				}
				return reply("application/json", `{"items":[{"snippet":{"title":"Live","publishedAt":"2026-12-01T12:00:00Z","channelTitle":"Station"},"contentDetails":{"duration":"PT1H2M3S"}}]}`)
			case "www.youtube.com/watch":
				if redirect {
					return reply("text/html", "no captions")
				}
				return reply("text/html", `<script>var player={"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk\u0026lang=en"}]};</script>`)
			case "www.youtube.com/api/timedtext":
				if r.URL.Query().Get("fmt") != "json3" || r.URL.Query().Get("lang") != "en" {
					t.Fatal(r.URL)
				}
				return reply("application/json", `{"events":[{"segs":[{"utf8":"Hello"}]},{"segs":[{"utf8":"`+strings.Repeat("界", 8001)+`"}]}]}`)
			default:
				t.Fatal("unexpected endpoint", r.URL)
				return nil
			}
		})
		m, err := e.Extract(t.Context(), "https://www.youtube.com/shorts/abcdefghijk")
		if err != nil {
			t.Fatal(err)
		}
		if redirect {
			if m.Title != "Fallback" || m.Text != "" {
				t.Fatal(m.Title)
			}
		} else if m.Publisher != "Station" || m.Title != "Live" || m.PublishedAt == nil || m.DurationSeconds == nil || *m.DurationSeconds != 3723 || utf8.RuneCountInString(m.Text) != 8000 || !strings.HasPrefix(m.Text, "Hello 界") {
			t.Errorf("unexpected video %s, %d bytes of captions", m.Title, len(m.Text))
		}
	}
}

func TestLocal(t *testing.T) {
	db := databases.Pool(t)
	ctx := t.Context()
	_, err := db.Exec(ctx, `INSERT INTO users(name,email,role,password_hash) VALUES('Sam','sam@example.com','viewer','x');
		INSERT INTO clips(id,user_id,broadcast,recording,duration_ms,renditions,title)
		SELECT 'abcdefghijkl',id,'sam.hang','20261201T000000Z',12500,'[]','Highlight' FROM users WHERE name='Sam';
		INSERT INTO recording_stats(broadcast,recording,title) VALUES('sam.hang','20261201T000000Z','Late show')`)
	if err != nil {
		t.Fatal(err)
	}
	e := reader(t, "", func(*http.Request) *http.Response { t.Fatal("unexpected fetch"); return nil })
	e.db = db
	clips := []string{origin + "/clip.html?id=abcdefghijkl", origin + "/clips/abcdefghijkl"}
	for _, clip := range clips {
		m, err := e.Extract(ctx, clip)
		if err != nil || m.Kind != "zaal_clip" || m.Title != "Highlight" || m.Author != "Sam" || m.DurationSeconds == nil || *m.DurationSeconds != 13 || m.PublishedAt == nil {
			t.Fatal(clip, m, err)
		}
		m, err = e.Video(ctx, clip)
		if err != nil || m.Kind != "zaal_clip" || m.Title != "Highlight" || m.Thumbnail != "/api/clips/abcdefghijkl/poster.jpg" {
			t.Fatal(clip, m, err)
		}
	}
	m, err := e.Extract(ctx, origin+"/?broadcast=sam.hang&recording=20261201T000000Z&t=32")
	if err != nil || m.Kind != "zaal_recording" || m.Title != "Late show" || m.Publisher != "sam.hang" {
		t.Fatal(m, err)
	}
	for _, field := range []string{"hidden_at", "deleted_at", "gone_at"} {
		if _, err := db.Exec(ctx, "UPDATE clips SET hidden_at=NULL,deleted_at=NULL,gone_at=NULL; UPDATE clips SET "+field+"=now()"); err != nil {
			t.Fatal(err)
		}
		for _, clip := range clips {
			if m, err := e.Extract(ctx, clip); err == nil || m.Title != "" {
				t.Fatal(field, clip, m, err)
			}
		}
	}
}

func TestFailures(t *testing.T) {
	e, err := New(nil, origin, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.Extract(t.Context(), "http://127.0.0.1/"); !errors.Is(err, errUnavailable) {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if _, err := e.Extract(ctx, "https://example.com/"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestUntrustedPage(t *testing.T) {
	e := reader(t, "fixture", func(r *http.Request) *http.Response {
		if r.Header.Get("X-Goog-Api-Key") != "" {
			t.Fatal("key on submitted link")
		}
		if r.URL.Path == "/oembed" {
			return reply("application/json", "invalid")
		}
		return reply("text/html", `<meta property="og:title" content="Page"><meta property="og:image" content="javascript:alert(1)">`)
	})
	for _, raw := range []string{videosAPI + "id=abcdefghijk", "https://reddit.com/r/news/comments/123"} {
		if m, err := e.Extract(t.Context(), raw); err != nil || m.Title != "Page" || m.Thumbnail != "" {
			t.Fatal(m, err)
		}
	}
}

func TestVideo(t *testing.T) {
	e := reader(t, "unused", func(r *http.Request) *http.Response {
		switch r.URL.Path {
		case "/oembed":
			return reply("application/json", `{"title":"Show","thumbnail_url":"https://img.example/show"}`)
		case "/watch":
			return reply("text/html", `<title>Website</title><script>{"lengthSeconds":"125"}</script>`)
		case "/Clip":
			return reply("text/html", `<title>Highlight</title><meta content="18" property="video:duration" />`)
		default:
			t.Fatalf("unexpected request %s", r.URL)
		}
		return nil
	})
	for _, tc := range []struct {
		url, title string
		seconds    int
	}{
		{"https://www.youtube.com/watch?v=abcdefghijk", "Show", 125},
		{"https://clips.twitch.tv/Clip", "Highlight", 18},
	} {
		m, err := e.Video(t.Context(), tc.url)
		if err != nil || m.Title != tc.title || m.DurationSeconds == nil || *m.DurationSeconds != tc.seconds || m.Text != "" {
			t.Fatalf("%+v %v", m, err)
		}
	}
	if _, err := e.Video(t.Context(), "https://example.com/video.mp4"); err == nil {
		t.Fatal("accepted unrelated host")
	}
}

type forbiddenBody struct{ t *testing.T }

func (b forbiddenBody) Read([]byte) (int, error) {
	b.t.Fatal("read a video body")
	return 0, io.EOF
}
func (forbiddenBody) Close() error { return nil }

func TestVideoIgnoresMediaBody(t *testing.T) {
	e := reader(t, "", func(*http.Request) *http.Response {
		resp := reply("video/mp4", "")
		resp.Body = forbiddenBody{t}
		return resp
	})
	if _, err := e.Video(t.Context(), "https://clips.twitch.tv/Media"); !errors.Is(err, errUnavailable) {
		t.Fatal(err)
	}
}
