package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/qoe"
	"github.com/subculture-collective/zaal/control/report"
	"github.com/subculture-collective/zaal/control/session"
	"github.com/subculture-collective/zaal/control/vod"
)

func TestListeners(t *testing.T) {
	live := directory.New(directory.Config{
		Announced:    func(context.Context) ([]string, error) { return nil, nil },
		ChannelNames: func(context.Context, []string) (map[string]string, error) { return nil, nil },
		DB:           &pgxpool.Pool{}, // Enable search. An empty query needs no database.
	})
	recordings := &vod.Handler{}
	public, internal := listeners(&auth.Service{}, nil, live, http.NotFoundHandler(), &session.Handler{}, &qoe.Collector{}, recordings, vod.NewClips(recordings, nil, nil), nil, report.New(nil, (&auth.Service{}).SessionUser), nil)

	// Check the selected pattern before dispatch. A missing poster and an
	// unregistered route both return 404. Database-backed reads only need matching.
	for _, tc := range []struct {
		method, path, pattern string
		status                int
	}{
		{"GET", "/api/stills", "/api/stills", 404},
		{"GET", "/api/stills/demo.hang/123.jpg", "/api/stills/", 404},
		{"GET", "/api/categories", "GET /api/categories", 200},
		{"GET", "/api/directory", "/api/directory", 200},
		{"POST", "/api/directory/heartbeat", "/api/directory/", 415},
		{"GET", "/api/search", "GET /api/search", 200},
		{"GET", "/api/session", "GET /api/session", 503},
		{"POST", "/api/qoe", "POST /api/qoe", 415},
		{"GET", "/api/me", "/", 401},
		{"GET", "/api/vods", "GET /api/vods", 0},
		{"GET", "/api/vods/demo/123/poster.jpg", "GET /api/vods/{broadcast}/{recording}/poster.jpg", 404},
		{"GET", "/api/clips", "GET /api/clips", 0},
		{"GET", "/api/clips/123/poster.jpg", "GET /api/clips/{id}/poster.jpg", 404},
		{"GET", "/api/following/videos", "GET /api/following/videos", 0},
		{"GET", "/api/channels/demo/info", "GET /api/channels/{channel}/info", 0},
		{"GET", "/api/channels/demo/emotes", "GET /api/channels/{channel}/emotes", 0},
		{"GET", "/api/follows", "GET /api/follows", 401},
		{"GET", "/api/reports", "GET /api/reports", 401},
		{"GET", "/api/preview", "GET /api/preview", 401},
		{"POST", "/internal/ingest/authorize", "/", 415},
		{"POST", "/internal/stage/compositor", "/", 415},
		{"GET", "/internal/emotes/demo", "GET /internal/emotes/{channel}", 0},
		{"GET", "/internal/follows/demo/bad", "GET /internal/follows/{channel}/{user}", 404},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			right, wrong := public, internal
			if strings.HasPrefix(tc.path, "/internal/") {
				right, wrong = internal, public
			}
			req := httptest.NewRequest(tc.method, tc.path, nil)
			if _, got := right.Handler(req); got != tc.pattern {
				t.Fatalf("matched %q, want %q", got, tc.pattern)
			}
			if tc.status != 0 {
				checkStatus(t, right, req, tc.status)
			}
			if _, got := wrong.Handler(req); got != "/" {
				t.Fatalf("wrong listener matched %q", got)
			}
			checkStatus(t, wrong, httptest.NewRequest(tc.method, tc.path, nil), 404)
		})
	}
	for _, mux := range []*http.ServeMux{public, internal} {
		checkStatus(t, mux, httptest.NewRequest("GET", "/healthz", nil), 200)
	}
}

func checkStatus(t *testing.T, h http.Handler, r *http.Request, want int) {
	t.Helper()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != want {
		t.Errorf("%s %s returned %d, want %d", r.Method, r.URL.Path, w.Code, want)
	}
}
