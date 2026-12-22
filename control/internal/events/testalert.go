package events

import (
	"encoding/json"
	"log"
	"mime"
	"net/http"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/ratelimit"
	"github.com/subculture-collective/zaal/control/internal/response"
)

// testAlert is what a test of each type that alert sources show says. to is the
// streamer's name.
func testAlert(kind, to string) (value string, ok bool) {
	switch kind {
	case "follow":
		return "Test viewer", true
	case "clip":
		return "", true
	case "redemption":
		return "Test viewer redeemed a test reward", true
	case "raid.in":
		data, _ := json.Marshal(Raid{From: "a test channel", To: to, Viewers: 10})
		return string(data), true
	}
	return "", false
}

// TestAlertRoutes adds the button that sends a test alert to the signed-in
// streamer's own alert sources. publish is nil when events are not configured.
func TestAlertRoutes(mux *http.ServeMux, user func(*http.Request) (*auth.User, error), publish Publish) {
	limit := ratelimit.New(time.Second, 1)
	// Sending changes what is on stream, so it refuses requests from other sites.
	protect := http.NewCrossOriginProtection()
	mux.Handle("POST /api/channel/alerts/test", protect.Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		fail := func(status int, message string) {
			_ = response.WriteJSON(w, status, map[string]string{"error": message})
		}
		u, err := user(r)
		switch {
		case err != nil:
			log.Printf("test alert: %v", err)
			fail(http.StatusInternalServerError, "could not send the test alert")
			return
		case u == nil:
			fail(http.StatusUnauthorized, "sign in first")
			return
		case u.Role != auth.Streamer && u.Role != auth.Admin:
			fail(http.StatusForbidden, "only a streamer can send a test alert")
			return
		}
		if media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); media != "application/json" {
			fail(http.StatusUnsupportedMediaType, "send application/json")
			return
		}
		var in struct {
			Type string `json:"type"`
		}
		var value string
		ok := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024)).Decode(&in) == nil
		if ok {
			value, ok = testAlert(in.Type, u.Name)
		}
		if !ok {
			fail(http.StatusBadRequest, "type is follow, clip, redemption or raid.in")
			return
		}
		if publish == nil {
			fail(http.StatusServiceUnavailable, "events are not configured")
			return
		}
		if ok, _ := limit.Allow(u.ID, time.Now()); !ok {
			w.Header().Set("Retry-After", "1")
			fail(http.StatusTooManyRequests, "one test alert a second")
			return
		}
		if in.Type == "redemption" {
			// A made-up cost, as the raid has made-up viewers.
			publish.Test(u.ID, in.Type+amountMark+"100", value)
		} else {
			publish.Test(u.ID, in.Type, value)
		}
		w.WriteHeader(http.StatusNoContent)
	})))
}
