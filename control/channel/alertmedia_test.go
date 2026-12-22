package channel

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"image"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/internal/ratelimit"
)

// mp3 is n silent MPEG 1 layer III frames at 128 kbit/s and 44.1 kHz, about 26 ms each.
func mp3(n int) []byte {
	frame := make([]byte, 417)
	copy(frame, []byte{0xff, 0xfb, 0x90, 0})
	return bytes.Repeat(frame, n)
}

func testImage(t *testing.T, format string, width, height int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	if format == "jpeg" {
		return encodeJPEG(t, img)
	}
	return encodePNG(t, img)
}

// oggPage is one Ogg page of one packet shorter than 255 bytes.
func oggPage(flags byte, serial uint32, position int64, packet []byte) []byte {
	page := make([]byte, 27, 28+len(packet))
	copy(page, "OggS")
	page[5] = flags
	binary.LittleEndian.PutUint64(page[6:], uint64(position))
	binary.LittleEndian.PutUint32(page[14:], serial)
	page[26] = 1
	return append(append(page, byte(len(packet))), packet...)
}

// opus is an Ogg Opus file of the given length, with 312 samples to skip.
func opus(seconds int) []byte {
	head := append([]byte("OpusHead"), 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0)
	return append(oggPage(2, 7, 0, head), oggPage(4, 7, int64(seconds)*48000+312, []byte("audio"))...)
}

func vorbis(seconds int) []byte {
	head := append([]byte("\x01vorbis"), 0, 0, 0, 0, 1)
	head = binary.LittleEndian.AppendUint32(head, 22050)
	return append(oggPage(2, 7, 0, head), oggPage(4, 7, int64(seconds)*22050, []byte("audio"))...)
}

func TestCheckAlertSound(t *testing.T) {
	tag := append([]byte{'I', 'D', '3', 4, 0, 0, 0, 0, 1, 0}, make([]byte, 128)...)
	for name, c := range map[string]struct {
		data []byte
		ext  string
	}{
		"mp3":            {mp3(100), "mp3"},
		"tagged mp3":     {append(tag, mp3(100)...), "mp3"},
		"15 seconds":     {mp3(574), "mp3"},
		"vorbis":         {vorbis(15), "ogg"},
		"opus":           {opus(15), "ogg"},
		"too long mp3":   {mp3(590), ""},
		"too long ogg":   {vorbis(16), ""},
		"too long opus":  {opus(16), ""},
		"one frame":      {mp3(1), ""},
		"text":           {[]byte("not a sound at all"), ""},
		"png":            {[]byte("\x89PNG\r\n\x1a\n" + strings.Repeat("x", 64)), ""},
		"mostly junk":    {append(mp3(2), make([]byte, 100_000)...), ""},
		"tag only":       {tag, ""},
		"cut ogg":        {opus(3)[:40], ""},
		"two ogg files":  {append(opus(3), opus(3)...), ""},
		"ogg video":      {oggPage(2, 1, 0, []byte("\x80theora0123456789")), ""},
		"ogg no length":  {oggPage(2, 1, 0, append([]byte("OpusHead"), make([]byte, 11)...)), ""},
		"ogg then junk":  {append(opus(3), "junk"...), ""},
		"empty":          {nil, ""},
		"long tag claim": {[]byte{'I', 'D', '3', 4, 0, 0, 0x7f, 0x7f, 0x7f, 0x7f}, ""},
	} {
		ext, err := checkAlertSound(c.data)
		if (err == nil) != (c.ext != "") || ext != c.ext {
			t.Errorf("%s: %q, %v", name, ext, err)
		}
	}
}

func TestAlertFiles(t *testing.T) {
	c := newChannelTest(t)
	c.h.limit, c.h.alertLimit = ratelimit.New(time.Nanosecond, 1000), ratelimit.New(time.Nanosecond, 1000)
	put := func(slot, user string, data []byte) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("PUT", "/api/channel/alerts/"+slot, bytes.NewReader(data))
		r.Header.Set("X-Test-User", c.users[user])
		w := httptest.NewRecorder()
		c.mux.ServeHTTP(w, r)
		return w
	}
	upload := func(slot string, data []byte) string {
		t.Helper()
		w := put(slot, "Alice_1", data)
		var got struct{ File, URL string }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.URL != "/api/alert-media/alice_1/"+got.File {
			t.Fatal(w.Code, w.Body.String())
		}
		return got.File
	}
	for user, status := range map[string]int{"": 401, "viewer_3": 403} {
		if w := put("image", user, testImage(t, "png", 8, 8)); w.Code != status {
			t.Fatalf("upload as %q: %d", user, w.Code)
		}
	}
	for name, bad := range map[string]struct {
		slot   string
		data   []byte
		status int
	}{
		"jpeg":           {"image", testImage(t, "jpeg", 8, 8), 415},
		"not an image":   {"image", []byte("<svg/>"), 415},
		"too wide":       {"image", testImage(t, "png", maxAlertImageSide+1, 1), 400},
		"big image":      {"image", make([]byte, MaxAlertImageBytes+1), 413},
		"not a sound":    {"sound", testImage(t, "png", 8, 8), 415},
		"big sound":      {"sound", make([]byte, MaxAlertSoundBytes+1), 413},
		"a long sound":   {"sound", mp3(600), 400},
		"sound as image": {"image", mp3(10), 415},
	} {
		w := put(bad.slot, "Alice_1", bad.data)
		if w.Code != bad.status || !strings.Contains(w.Body.String(), `"error"`) {
			t.Errorf("%s: %d %s", name, w.Code, w.Body.String())
		}
	}
	if len(c.store) != 0 {
		t.Fatal("stored a refused file")
	}

	image, sound := upload("image", testImage(t, "png", 8, 8)), upload("sound", mp3(10))
	if !strings.HasSuffix(image, ".png") || !strings.HasSuffix(sound, ".mp3") || len(c.store) != 2 {
		t.Fatal(image, sound, len(c.store))
	}
	// Served to anyone, typed by us, and in parts.
	r := httptest.NewRequest("GET", "/api/alert-media/alice_1/"+sound, nil)
	r.Header.Set("Range", "bytes=0-3")
	w := httptest.NewRecorder()
	c.mux.ServeHTTP(w, r)
	if w.Code != http.StatusPartialContent || w.Header().Get("Content-Type") != "audio/mpeg" || w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Body.Len() != 4 {
		t.Fatal(w.Code, w.Header())
	}
	for _, path := range []string{"alice_1/0000000000000000.png", "bob_2/" + image, "alice_1/nope.png"} {
		if w := c.do("GET", "/api/alert-media/"+path, "", nil); w.Code != 404 {
			t.Fatal(path, w.Code)
		}
	}

	save := func(user string, change func(*alertLook)) *httptest.ResponseRecorder {
		t.Helper()
		alerts := defaultAlerts()
		s := alerts["follow"]
		change(&s.alertLook)
		alerts["follow"] = s
		return c.do("PUT", "/api/channel/alerts", user, alertBody{alerts})
	}
	// Only the channel's own files.
	if w := save("bob_2", func(s *alertLook) { s.Image = image }); w.Code != 400 {
		t.Fatal(w.Code, w.Body.String())
	}
	for _, change := range []func(*alertLook){
		func(s *alertLook) { s.Image = sound },
		func(s *alertLook) { s.Sound = "../x.mp3" },
		func(s *alertLook) { s.Volume = 101 },
		func(s *alertLook) { s.Volume = -1 },
	} {
		if w := save("Alice_1", change); w.Code != 400 {
			t.Fatal(w.Code, w.Body.String())
		}
	}
	w = save("Alice_1", func(s *alertLook) {
		s.Image, s.Sound, s.Volume, s.ImageURL = image, sound, 40, "https://elsewhere.example/x"
	})
	var got alertBody
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil {
		t.Fatal(w.Body.String())
	}
	if f := got.Alerts["follow"]; f.ImageURL != "/api/alert-media/alice_1/"+image || f.SoundURL != "/api/alert-media/alice_1/"+sound || f.Volume != 40 {
		t.Fatal(f)
	}

	// A variant's files are kept as the standard alert's are.
	alerts := defaultAlerts()
	raid := alerts["raid"]
	raid.Variants = []alertVariant{{ID: "a", Enabled: true, alertLook: alertLook{Seconds: 6, Image: image, Sound: sound}, Weight: 1}}
	alerts["raid"] = raid
	if w := c.do("PUT", "/api/channel/alerts", "Alice_1", alertBody{alerts}); w.Code != 200 || !strings.Contains(w.Body.String(), "/api/alert-media/alice_1/"+image) {
		t.Fatal(w.Code, w.Body.String())
	}
	if w := c.do("GET", "/api/alert-media/alice_1/"+image, "", nil); w.Code != 200 {
		t.Fatal(w.Code)
	}

	// A save that stops naming a file deletes it; one never saved stays until it is stale.
	unused := upload("image", testImage(t, "png", 9, 9))
	if w := save("Alice_1", func(s *alertLook) { s.Sound = sound }); w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	if w := c.do("GET", "/api/alert-media/alice_1/"+image, "", nil); w.Code != 404 {
		t.Fatal(w.Code)
	}
	if _, ok := c.store["alerts/alice_1/"+image]; ok || len(c.store) != 2 {
		t.Fatal(c.store)
	}
	c.h.now = func() time.Time { return time.Now().Add(staleUpload + time.Minute) }
	fresh := upload("image", testImage(t, "png", 10, 10))
	for file, kept := range map[string]bool{unused: false, sound: true, fresh: true} {
		if _, ok := c.store["alerts/alice_1/"+file]; ok != kept {
			t.Fatal(file, ok)
		}
	}
}

// Settings saved before alerts had files read with the new fields' defaults.
func TestAlertsSavedBeforeFiles(t *testing.T) {
	alerts, err := storedAlerts([]byte(`{"follow":{"enabled":false,"seconds":9,"message":"Hi"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if got := alerts["follow"]; !reflect.DeepEqual(got, setting(false, 9, "Hi")) {
		t.Fatalf("%+v", got)
	}
	if !reflect.DeepEqual(alerts["raid"], defaultAlerts()["raid"]) {
		t.Fatal(alerts["raid"])
	}
}
