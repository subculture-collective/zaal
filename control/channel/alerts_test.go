package channel

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAlerts(t *testing.T) {
	c := newChannelTest(t)
	var published []string
	c.h.Publish = func(owner, kind, value string) {
		if owner == c.users["Alice_1"] {
			published = append(published, kind)
		}
	}
	const path = "/api/channel/alerts"
	read := func(body []byte) map[string]alertSetting {
		t.Helper()
		var got alertBody
		if err := json.Unmarshal(body, &got); err != nil {
			t.Fatal(err, string(body))
		}
		return got.Alerts
	}
	for user, status := range map[string]int{"": 401, "viewer_3": 403} {
		if w := c.do("GET", path, user, nil); w.Code != status {
			t.Fatalf("GET as %q: %d", user, w.Code)
		}
		if w := c.do("PUT", path, user, alertBody{defaultAlerts()}); w.Code != status {
			t.Fatalf("PUT as %q: %d", user, w.Code)
		}
	}
	// A channel that never saved gets what alerts.html always did.
	got := read(c.do("GET", path, "Alice_1", nil).Body.Bytes())
	for kind, enabled := range map[string]bool{"follow": true, "raid": true, "redemption": true, "clip": true, "poll": false, "goal": false} {
		if got[kind] != (alertSetting{Enabled: enabled, Seconds: 6, Volume: 100}) {
			t.Fatalf("default %s = %+v", kind, got[kind])
		}
	}

	for name, change := range map[string]func(map[string]alertSetting){
		"no seconds":    func(m map[string]alertSetting) { m["clip"] = alertSetting{Enabled: true} },
		"long duration": func(m map[string]alertSetting) { m["clip"] = alertSetting{Seconds: 100} },
		"long message": func(m map[string]alertSetting) {
			m["clip"] = alertSetting{Seconds: 5, Message: strings.Repeat("é", maxAlertMessage+1)}
		},
		"two lines":    func(m map[string]alertSetting) { m["clip"] = alertSetting{Seconds: 5, Message: "a\nb"} },
		"missing type": func(m map[string]alertSetting) { delete(m, "poll") },
		"unknown type": func(m map[string]alertSetting) { delete(m, "poll"); m["tip"] = alertSetting{Seconds: 5} },
	} {
		bad := defaultAlerts()
		change(bad)
		if w := c.do("PUT", path, "Alice_1", alertBody{bad}); w.Code != 400 {
			t.Fatalf("%s: %d", name, w.Code)
		}
	}
	if len(published) != 0 {
		t.Fatal(published)
	}

	want := defaultAlerts()
	want["follow"] = alertSetting{Enabled: false, Seconds: 99, Message: " Welcome, {name}! ", Volume: 100}
	want["poll"] = alertSetting{Enabled: true, Seconds: 1}
	if w := c.do("PUT", path, "Alice_1", alertBody{want}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	want["follow"] = alertSetting{Seconds: 99, Message: "Welcome, {name}!", Volume: 100}
	got = read(c.do("GET", path, "Alice_1", nil).Body.Bytes())
	if got["follow"] != want["follow"] || got["poll"] != want["poll"] {
		t.Fatal(got)
	}
	if len(published) != 1 || published[0] != "alerts.changed" {
		t.Fatal(published)
	}

	// The paired source reads its owner's, and nothing once the owner is not a streamer.
	source := func() *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		c.h.AlertsSource(w, httptest.NewRequest("GET", path+"/source", nil), c.users["Alice_1"])
		return w
	}
	if w := source(); w.Code != 200 || read(w.Body.Bytes())["follow"] != want["follow"] {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, err := c.pool.Exec(t.Context(), "UPDATE users SET role='viewer' WHERE id=$1", c.users["Alice_1"]); err != nil {
		t.Fatal(err)
	}
	if w := source(); w.Code != 403 {
		t.Fatal(w.Code)
	}
}
