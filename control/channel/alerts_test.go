package channel

import (
	"encoding/json"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/internal/ratelimit"
)

// setting is a type's setting with a standard alert and no variants.
func setting(enabled bool, seconds int, message string) alertSetting {
	return alertSetting{Enabled: enabled, alertLook: alertLook{Seconds: seconds, Message: message, Volume: 100, Style: defaultLook().Style}, Variants: []alertVariant{}}
}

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
		if !reflect.DeepEqual(got[kind], setting(enabled, 6, "")) {
			t.Fatalf("default %s = %+v", kind, got[kind])
		}
	}

	for name, change := range map[string]func(map[string]alertSetting){
		"no seconds":    func(m map[string]alertSetting) { m["clip"] = setting(true, 0, "") },
		"long duration": func(m map[string]alertSetting) { m["clip"] = setting(false, 100, "") },
		"long message": func(m map[string]alertSetting) {
			m["clip"] = setting(false, 5, strings.Repeat("é", maxAlertMessage+1))
		},
		"two lines":    func(m map[string]alertSetting) { m["clip"] = setting(false, 5, "a\nb") },
		"missing type": func(m map[string]alertSetting) { delete(m, "poll") },
		"unknown type": func(m map[string]alertSetting) { delete(m, "poll"); m["tip"] = setting(false, 5, "") },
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
	want["follow"] = setting(false, 99, " Welcome, {name}! ")
	want["poll"] = setting(true, 1, "")
	if w := c.do("PUT", path, "Alice_1", alertBody{want}); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	want["follow"] = setting(false, 99, "Welcome, {name}!")
	got = read(c.do("GET", path, "Alice_1", nil).Body.Bytes())
	if !reflect.DeepEqual(got["follow"], want["follow"]) || !reflect.DeepEqual(got["poll"], want["poll"]) {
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
	if w := source(); w.Code != 200 || !reflect.DeepEqual(read(w.Body.Bytes())["follow"], want["follow"]) {
		t.Fatal(w.Code, w.Body.String())
	}
	if _, err := c.pool.Exec(t.Context(), "UPDATE users SET role='viewer' WHERE id=$1", c.users["Alice_1"]); err != nil {
		t.Fatal(err)
	}
	if w := source(); w.Code != 403 {
		t.Fatal(w.Code)
	}
}

func TestAlertVariants(t *testing.T) {
	c := newChannelTest(t)
	c.h.limit = ratelimit.New(time.Nanosecond, 1000)
	save := func(kind string, variants ...any) (int, []alertVariant) {
		t.Helper()
		body := map[string]any{}
		for k, s := range defaultAlerts() {
			body[k] = s
		}
		body[kind] = map[string]any{"enabled": true, "seconds": 6, "randomize": true, "variants": variants}
		w := c.do("PUT", "/api/channel/alerts", "Alice_1", map[string]any{"alerts": body})
		var got alertBody
		if w.Code == 200 {
			if err := json.Unmarshal(c.do("GET", "/api/channel/alerts", "Alice_1", nil).Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
		}
		return w.Code, got.Alerts[kind].Variants
	}
	// What a variant leaves out has its default.
	code, got := save("raid", map[string]any{"id": "big", "min_amount": 50, "message": " {name}! "}, map[string]any{"id": "off", "enabled": false, "weight": 3, "seconds": 9, "volume": 0})
	plain := defaultLook().Style
	want := []alertVariant{
		{ID: "big", Enabled: true, alertLook: alertLook{Seconds: 6, Message: "{name}!", Volume: 100, Style: plain}, MinAmount: 50, Weight: 1},
		{ID: "off", alertLook: alertLook{Seconds: 9, Style: plain}, Weight: 3},
	}
	if code != 200 || !reflect.DeepEqual(got, want) {
		t.Fatalf("%d %+v", code, got)
	}
	var many []any
	for i := range maxAlertVariants + 1 {
		many = append(many, map[string]any{"id": strconv.Itoa(i)})
	}
	if code, _ := save("raid", many[:maxAlertVariants]...); code != 200 {
		t.Fatal(code)
	}
	for name, c := range map[string]struct {
		kind     string
		variants []any
	}{
		"eleven":          {"raid", many},
		"no id":           {"raid", []any{map[string]any{}}},
		"same id":         {"raid", []any{many[0], many[0]}},
		"odd id":          {"raid", []any{map[string]any{"id": "A b"}}},
		"no weight":       {"raid", []any{map[string]any{"id": "a", "weight": 0}}},
		"heavy":           {"raid", []any{map[string]any{"id": "a", "weight": 101}}},
		"negative amount": {"raid", []any{map[string]any{"id": "a", "min_amount": -1}}},
		"follow amount":   {"follow", []any{map[string]any{"id": "a", "min_amount": 1}}},
		"long stay":       {"raid", []any{map[string]any{"id": "a", "seconds": 100}}},
		"another's image": {"raid", []any{map[string]any{"id": "a", "image": "0123456789abcdef.png"}}},
	} {
		if code, _ := save(c.kind, c.variants...); code != 400 {
			t.Errorf("%s: %d", name, code)
		}
	}
}

func TestAlertStyle(t *testing.T) {
	c := newChannelTest(t)
	c.h.limit = ratelimit.New(time.Nanosecond, 1000)
	save := func(style string) (int, alertStyle) {
		t.Helper()
		body := map[string]any{}
		for k, s := range defaultAlerts() {
			body[k] = s
		}
		body["follow"] = json.RawMessage(`{"enabled":true,"seconds":6,"style":` + style + `}`)
		w := c.do("PUT", "/api/channel/alerts", "Alice_1", map[string]any{"alerts": body})
		var got alertBody
		if w.Code == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
		}
		return w.Code, got.Alerts["follow"].Style
	}
	// What a style leaves out, and a setting without one, keep the source's own look.
	for _, none := range []string{`{}`, `null`} {
		if code, got := save(none); code != 200 || !reflect.DeepEqual(got, defaultLook().Style) {
			t.Fatalf("%s: %d %+v", none, code, got)
		}
	}
	padding := 0
	want := alertStyle{Font: "mono", Size: 96, Color: "#ff0000", Accent: "#00ff00", Background: "#000000",
		Padding: &padding, In: "slide-up", Out: "pop"}
	code, got := save(`{"font":"mono","size":96,"color":"#ff0000","accent":"#00ff00","background":"#000000",
		"opacity":0,"padding":0,"radius":0,"in":"slide-up","out":"pop"}`)
	if code != 200 || !reflect.DeepEqual(got, want) {
		t.Fatalf("%d %+v", code, got)
	}
	for _, bad := range []string{
		`{"font":"Comic Sans"}`, `{"size":7}`, `{"size":97}`, `{"color":"red"}`, `{"accent":"#FFF"}`,
		`{"background":"url(x)"}`, `{"opacity":101}`, `{"padding":65}`, `{"padding":-1}`, `{"radius":49}`,
		`{"in":"spin"}`, `{"out":"spin"}`,
	} {
		if code, _ := save(bad); code != 400 {
			t.Errorf("%s: %d", bad, code)
		}
	}
}
