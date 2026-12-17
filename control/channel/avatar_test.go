package channel

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/internal/s3"
)

// A 1x1 lossless WebP.
var webp1x1, _ = base64.StdEncoding.DecodeString("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==")

func encodePNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func encodeJPEG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, img, nil); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// filled is a w by h image of one opaque colour.
func filled(w, h int, c color.NRGBA) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < len(img.Pix); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = c.R, c.G, c.B, c.A
	}
	return img
}

// decoded returns the avatar's image and its format.
func decoded(t *testing.T, a avatarImage) (image.Image, string) {
	t.Helper()
	img, format, err := image.Decode(bytes.NewReader(a.data))
	if err != nil {
		t.Fatal(err)
	}
	return img, format
}

func TestAvatarIsASquareOfAtMost300Pixels(t *testing.T) {
	for _, tc := range []struct {
		name        string
		data        []byte
		side        int
		format, ext string
	}{
		// Wide, tall and large: the centred square, scaled down to 300.
		{"wide jpeg", encodeJPEG(t, filled(1200, 800, color.NRGBA{200, 30, 30, 255})), 300, "jpeg", "jpg"},
		{"tall png", encodePNG(t, filled(500, 1500, color.NRGBA{30, 200, 30, 255})), 300, "jpeg", "jpg"},
		// Smaller than 300: cropped, not scaled up.
		{"small wide png", encodePNG(t, filled(200, 120, color.NRGBA{30, 30, 200, 255})), 120, "jpeg", "jpg"},
		{"exactly 300", encodePNG(t, filled(300, 300, color.NRGBA{30, 30, 200, 255})), 300, "jpeg", "jpg"},
		{"tiny", encodePNG(t, filled(1, 1, color.NRGBA{255, 255, 255, 255})), 1, "jpeg", "jpg"},
		// Transparency is kept, so it stays PNG.
		{"transparent png", encodePNG(t, filled(400, 400, color.NRGBA{200, 30, 30, 128})), 300, "png", "png"},
	} {
		a, err := makeAvatar(tc.data)
		if err != nil {
			t.Errorf("%s: %v", tc.name, err)
			continue
		}
		img, format := decoded(t, a)
		if b := img.Bounds(); b.Dx() != tc.side || b.Dy() != tc.side || format != tc.format ||
			!strings.HasSuffix(a.file, "."+tc.ext) || len(a.file) != 16+1+len(tc.ext) {
			t.Errorf("%s: %v %s file %s, want %d square %s", tc.name, img.Bounds(), format, a.file, tc.side, tc.format)
		}
		if want := map[string]string{"jpg": "image/jpeg", "png": "image/png"}[tc.ext]; a.contentType != want {
			t.Errorf("%s: content type %s, want %s", tc.name, a.contentType, want)
		}
	}
}

func TestAvatarKeepsTheMiddleOfTheImage(t *testing.T) {
	// 600 by 200: red sides, and a green square of 200 in the middle.
	src := filled(600, 200, color.NRGBA{220, 0, 0, 255})
	for y := range 200 {
		for x := 200; x < 400; x++ {
			src.SetNRGBA(x, y, color.NRGBA{0, 220, 0, 255})
		}
	}
	a, err := makeAvatar(encodePNG(t, src))
	if err != nil {
		t.Fatal(err)
	}
	img, _ := decoded(t, a)
	if b := img.Bounds(); b.Dx() != 200 || b.Dy() != 200 {
		t.Fatalf("size %v", b)
	}
	for _, p := range []image.Point{{2, 2}, {197, 2}, {100, 100}, {2, 197}, {197, 197}} {
		r, g, _, _ := img.At(p.X, p.Y).RGBA()
		if g>>8 < 180 || r>>8 > 40 {
			t.Errorf("pixel %v is not green: r=%d g=%d", p, r>>8, g>>8)
		}
	}
}

func TestAvatarTakesAWebP(t *testing.T) {
	a, err := makeAvatar(webp1x1)
	if err != nil {
		t.Fatal(err)
	}
	if img, _ := decoded(t, a); img.Bounds().Dx() != 1 || img.Bounds().Dy() != 1 {
		t.Fatalf("size %v", img.Bounds())
	}
}

func TestAvatarNameFollowsTheImage(t *testing.T) {
	red := encodePNG(t, filled(50, 50, color.NRGBA{255, 0, 0, 255}))
	blue := encodePNG(t, filled(50, 50, color.NRGBA{0, 0, 255, 255}))
	one, _ := makeAvatar(red)
	again, _ := makeAvatar(red)
	other, _ := makeAvatar(blue)
	if one.file != again.file || one.file == other.file || !avatarFilePattern.MatchString(one.file) {
		t.Fatalf("names %s %s %s", one.file, again.file, other.file)
	}
}

func TestAvatarChecksTheBytesNotTheName(t *testing.T) {
	var gifData bytes.Buffer
	if err := gif.Encode(&gifData, image.NewPaletted(image.Rect(0, 0, 20, 20), []color.Color{color.Black, color.White}), nil); err != nil {
		t.Fatal(err)
	}
	valid := encodePNG(t, filled(40, 40, color.NRGBA{1, 2, 3, 255}))
	// A header that is fine over damaged pixels: the size check passes and the decode fails.
	damaged := append(bytes.Clone(valid[:len(valid)/2]), bytes.Repeat([]byte{0xff}, 10)...)

	for _, tc := range []struct {
		name   string
		data   []byte
		status int
	}{
		{"gif", gifData.Bytes(), http.StatusUnsupportedMediaType},
		{"svg", []byte("<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'/>"), http.StatusUnsupportedMediaType},
		{"html", []byte("<script>alert(1)</script>"), http.StatusUnsupportedMediaType},
		{"png signature only", valid[:8], http.StatusUnsupportedMediaType},
		{"empty", nil, http.StatusBadRequest},
		{"damaged pixels", damaged, http.StatusBadRequest},
		// A few hundred bytes that decode into 4097 by 1,000 pixels are refused from the header.
		{"too wide", encodePNG(t, image.NewGray(image.Rect(0, 0, maxSourceSide+1, 10))), http.StatusBadRequest},
		{"too tall", encodePNG(t, image.NewGray(image.Rect(0, 0, 10, maxSourceSide+1))), http.StatusBadRequest},
		{"too many bytes", bytes.Repeat([]byte{1}, MaxAvatarBytes+1), http.StatusRequestEntityTooLarge},
	} {
		if _, err := makeAvatar(tc.data); statusOf(err) != tc.status {
			t.Errorf("%s: %v, want status %d", tc.name, err, tc.status)
		}
	}
	// The largest accepted size decodes.
	if _, err := makeAvatar(encodePNG(t, image.NewGray(image.Rect(0, 0, maxSourceSide, 4)))); err != nil {
		t.Errorf("4096 wide: %v", err)
	}
}

// memStore is a bucket in memory.
type memStore struct{ objects map[string][]byte }

func (m *memStore) Get(_ context.Context, key string, _ http.Header) (*http.Response, error) {
	data, ok := m.objects[key]
	if !ok {
		return nil, s3.ErrNotFound
	}
	return &http.Response{StatusCode: http.StatusOK, ContentLength: int64(len(data)), Body: io.NopCloser(bytes.NewReader(data))}, nil
}

func (m *memStore) Put(_ context.Context, key string, body []byte, _ string) error {
	m.objects[key] = bytes.Clone(body)
	return nil
}

func (m *memStore) Delete(_ context.Context, key string) error {
	delete(m.objects, key)
	return nil
}

func (ct *channelTest) raw(method, path, user string, body []byte) *httptest.ResponseRecorder {
	ct.t.Helper()
	r := httptest.NewRequest(method, path, bytes.NewReader(body))
	if user != "" {
		r.Header.Set("X-Test-User", ct.users[user])
	}
	w := httptest.NewRecorder()
	ct.mux.ServeHTTP(w, r)
	return w
}

// upload sends the image as the avatar of alice_1 and returns the URL it is served from.
func (ct *channelTest) upload(user string, data []byte) string {
	ct.t.Helper()
	w := ct.raw("PUT", "/api/channels/alice_1/avatar", user, data)
	if w.Code != http.StatusOK {
		ct.t.Fatalf("upload as %s: %d %s", user, w.Code, w.Body)
	}
	var reply struct {
		AvatarURL string `json:"avatar_url"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
		ct.t.Fatal(err)
	}
	return reply.AvatarURL
}

func (ct *channelTest) keys() []string {
	var keys []string
	for k := range ct.store.objects {
		keys = append(keys, k)
	}
	return keys
}

func TestStreamerUploadsReplacesAndRemovesTheAvatar(t *testing.T) {
	ct := newChannelTest(t)
	first := encodeJPEG(t, filled(900, 600, color.NRGBA{200, 80, 20, 255}))

	url := ct.upload("Alice_1", first)
	if !strings.HasPrefix(url, "/api/avatars/alice_1/") || !strings.HasSuffix(url, ".jpg") {
		t.Fatalf("url %q", url)
	}
	if got := ct.get("alice_1").AvatarURL; got != url {
		t.Fatalf("info says %q, upload said %q", got, url)
	}
	// One object, under the avatar prefix, of the made image rather than the upload.
	keys := ct.keys()
	if len(keys) != 1 || keys[0] != "avatars/alice_1/"+strings.TrimPrefix(url, "/api/avatars/alice_1/") {
		t.Fatalf("objects %v", keys)
	}
	if stored := ct.store.objects[keys[0]]; bytes.Equal(stored, first) {
		t.Fatal("stored the upload as it came")
	}

	// Anyone gets it, with the headers an image from a user needs.
	w := ct.raw("GET", url, "", nil)
	if w.Code != http.StatusOK || !bytes.Equal(w.Body.Bytes(), ct.store.objects[keys[0]]) {
		t.Fatalf("serve: %d, %d bytes", w.Code, w.Body.Len())
	}
	for header, want := range map[string]string{
		"Content-Type":            "image/jpeg",
		"Cache-Control":           "public, max-age=31536000, immutable",
		"X-Content-Type-Options":  "nosniff",
		"Content-Security-Policy": "default-src 'none'; sandbox",
	} {
		if got := w.Header().Get(header); got != want {
			t.Errorf("%s = %q, want %q", header, got, want)
		}
	}
	cfg, _, err := image.DecodeConfig(w.Body)
	if err != nil || cfg.Width != 300 || cfg.Height != 300 {
		t.Fatalf("served image %+v, %v", cfg, err)
	}

	// Saving the info leaves the avatar alone, and the answer shows it.
	save := ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", Info{Stream: Stream{Title: "Live", AvatarURL: "https://example.com/other.png"}})
	var saved Info
	_ = json.Unmarshal(save.Body.Bytes(), &saved)
	if save.Code != http.StatusOK || saved.AvatarURL != url || ct.get("alice_1").AvatarURL != url {
		t.Fatalf("save: %d %s", save.Code, save.Body)
	}

	// The same image again keeps its object; another image replaces it and deletes the old one.
	if again := ct.upload("Alice_1", first); again != url || len(ct.keys()) != 1 {
		t.Fatalf("same image: %s, objects %v", again, ct.keys())
	}
	second := ct.upload("admin_5", encodePNG(t, filled(64, 64, color.NRGBA{20, 80, 200, 128})))
	if second == url || !strings.HasSuffix(second, ".png") || len(ct.keys()) != 1 {
		t.Fatalf("second %s, objects %v", second, ct.keys())
	}
	if w := ct.raw("GET", url, "", nil); w.Code != http.StatusNotFound {
		t.Fatalf("old avatar: %d", w.Code)
	}
	if w := ct.raw("GET", second, "", nil); w.Code != http.StatusOK || w.Header().Get("Content-Type") != "image/png" {
		t.Fatalf("new avatar: %d %s", w.Code, w.Header().Get("Content-Type"))
	}
	// Another channel cannot be asked for this file.
	if w := ct.raw("GET", strings.Replace(second, "alice_1", "bob_2", 1), "", nil); w.Code != http.StatusNotFound {
		t.Fatalf("under another channel: %d", w.Code)
	}

	// Removing takes the object, the file and the URL; doing it twice is fine.
	for range 2 {
		if w := ct.raw("DELETE", "/api/channels/alice_1/avatar", "Alice_1", nil); w.Code != http.StatusNoContent {
			t.Fatalf("remove: %d %s", w.Code, w.Body)
		}
	}
	if got := ct.get("alice_1"); got.AvatarURL != "" || got.Title != "Live" {
		t.Fatalf("after removing: %+v", got)
	}
	if len(ct.keys()) != 0 {
		t.Fatalf("objects left: %v", ct.keys())
	}
	if w := ct.raw("GET", second, "", nil); w.Code != http.StatusNotFound {
		t.Fatalf("removed avatar: %d", w.Code)
	}
}

func TestAPastedAvatarKeepsWorkingUntilAnUpload(t *testing.T) {
	ct := newChannelTest(t)
	// What a channel saved before uploads: only the column is written, as no route writes it now.
	if _, err := ct.pool.Exec(t.Context(),
		"INSERT INTO channel_info (user_id, title, avatar_url) VALUES ($1, 'Old', 'https://images.example/me.png')", ct.users["Alice_1"]); err != nil {
		t.Fatal(err)
	}
	pasted := "https://images.example/me.png"
	if got := ct.get("alice_1").AvatarURL; got != pasted {
		t.Fatalf("pasted URL reads as %q", got)
	}
	// Saving the info, whatever it sends, neither changes nor drops it.
	for _, sent := range []string{pasted, "", "https://images.example/new.png", "not a url"} {
		w := ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", Info{Stream: Stream{Title: "Old", AvatarURL: sent}})
		var saved Info
		_ = json.Unmarshal(w.Body.Bytes(), &saved)
		if w.Code != http.StatusOK || saved.AvatarURL != pasted || ct.get("alice_1").AvatarURL != pasted {
			t.Fatalf("save sending %q: %d %s", sent, w.Code, w.Body)
		}
	}
	// An upload takes its place, and removing leaves none, not the pasted one.
	url := ct.upload("Alice_1", encodePNG(t, filled(80, 80, color.NRGBA{9, 9, 9, 255})))
	if got := ct.get("alice_1").AvatarURL; got != url {
		t.Fatalf("after upload: %q", got)
	}
	ct.raw("DELETE", "/api/channels/alice_1/avatar", "Alice_1", nil)
	if got := ct.get("alice_1").AvatarURL; got != "" {
		t.Fatalf("after remove: %q", got)
	}

	// A pasted URL can be removed on its own, with no store at all.
	if _, err := ct.pool.Exec(t.Context(), "UPDATE channel_info SET avatar_url = $2 WHERE user_id = $1", ct.users["Alice_1"], pasted); err != nil {
		t.Fatal(err)
	}
	ct.h.store = nil
	if w := ct.raw("DELETE", "/api/channels/alice_1/avatar", "Alice_1", nil); w.Code != http.StatusNoContent || ct.get("alice_1").AvatarURL != "" {
		t.Fatalf("remove without a store: %d", w.Code)
	}
}

func TestOnlyTheStreamerOrAnAdminChangesTheAvatar(t *testing.T) {
	ct := newChannelTest(t)
	png := encodePNG(t, filled(40, 40, color.NRGBA{1, 1, 1, 255}))
	for _, tc := range []struct {
		method, user, channel string
		status                int
	}{
		{"PUT", "", "alice_1", http.StatusUnauthorized},
		{"PUT", "bob_2", "alice_1", http.StatusForbidden},
		{"PUT", "viewer_3", "alice_1", http.StatusForbidden},
		{"PUT", "viewer_3", "viewer_3", http.StatusNotFound},
		{"PUT", "Alice_1", "nobody", http.StatusNotFound},
		{"DELETE", "", "alice_1", http.StatusUnauthorized},
		{"DELETE", "bob_2", "alice_1", http.StatusForbidden},
		{"DELETE", "viewer_3", "alice_1", http.StatusForbidden},
	} {
		if w := ct.raw(tc.method, "/api/channels/"+tc.channel+"/avatar", tc.user, png); w.Code != tc.status {
			t.Errorf("%s by %q on %s: %d %s, want %d", tc.method, tc.user, tc.channel, w.Code, w.Body, tc.status)
		}
	}
	if len(ct.keys()) != 0 || ct.get("alice_1").AvatarURL != "" {
		t.Fatalf("someone else changed it: %v", ct.keys())
	}

	// Another user cannot remove the streamer's avatar either.
	url := ct.upload("Alice_1", png)
	if w := ct.raw("DELETE", "/api/channels/alice_1/avatar", "bob_2", nil); w.Code != http.StatusForbidden || ct.get("alice_1").AvatarURL != url {
		t.Fatalf("removed by another streamer: %d", w.Code)
	}

	// Another site's page cannot change it.
	r := httptest.NewRequest("PUT", "/api/channels/alice_1/avatar", bytes.NewReader(png))
	r.Header.Set("X-Test-User", ct.users["Alice_1"])
	r.Header.Set("Sec-Fetch-Site", "cross-site")
	rec := httptest.NewRecorder()
	ct.mux.ServeHTTP(rec, r)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site: %d", rec.Code)
	}
}

func TestAvatarUploadRefusals(t *testing.T) {
	ct := newChannelTest(t)
	for _, tc := range []struct {
		name    string
		body    []byte
		status  int
		message string
	}{
		{"svg named png", []byte("<svg xmlns='http://www.w3.org/2000/svg'/>"), http.StatusUnsupportedMediaType, "image: need a JPEG, PNG or WebP image"},
		{"empty", nil, http.StatusBadRequest, "image: choose an image file"},
		{"over 2 MB", bytes.Repeat([]byte{1}, MaxAvatarBytes+1), http.StatusRequestEntityTooLarge, "image: at most 2 MB"},
	} {
		w := ct.raw("PUT", "/api/channels/alice_1/avatar", "Alice_1", tc.body)
		if w.Code != tc.status || !strings.Contains(w.Body.String(), tc.message) {
			t.Errorf("%s: %d %s, want %d %q", tc.name, w.Code, w.Body, tc.status, tc.message)
		}
	}
	// Exactly 2 MB is not too many bytes: it is read, and then refused as not an image.
	if w := ct.raw("PUT", "/api/channels/alice_1/avatar", "Alice_1", bytes.Repeat([]byte{1}, MaxAvatarBytes)); w.Code != http.StatusUnsupportedMediaType {
		t.Errorf("exactly 2 MB: %d", w.Code)
	}
	if len(ct.keys()) != 0 || ct.get("alice_1").AvatarURL != "" {
		t.Fatalf("a refused upload left %v", ct.keys())
	}
	// A bad file name or channel is a 404, not a lookup.
	for _, path := range []string{
		"/api/avatars/alice_1/x.jpg", "/api/avatars/alice_1/0123456789abcdef.gif", "/api/avatars/alice_1/0123456789abcdef.jpg",
		"/api/avatars/Alice_1/0123456789abcdef.jpg", "/api/avatars/a/0123456789abcdef.jpg",
	} {
		if w := ct.raw("GET", path, "", nil); w.Code != http.StatusNotFound {
			t.Errorf("GET %s: %d", path, w.Code)
		}
	}
}

func TestAvatarUploadsNeedTheStore(t *testing.T) {
	ct := newChannelTest(t)
	ct.h.store = nil
	png := encodePNG(t, filled(40, 40, color.NRGBA{1, 1, 1, 255}))
	if w := ct.raw("PUT", "/api/channels/alice_1/avatar", "Alice_1", png); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("upload: %d", w.Code)
	}
	if w := ct.raw("GET", "/api/avatars/alice_1/0123456789abcdef.jpg", "", nil); w.Code != http.StatusServiceUnavailable {
		t.Fatalf("serve: %d", w.Code)
	}
	// Someone else still gets 403, not a hint about the setup.
	if w := ct.raw("PUT", "/api/channels/alice_1/avatar", "bob_2", png); w.Code != http.StatusForbidden {
		t.Fatalf("other user: %d", w.Code)
	}
}

func TestAvatarURLPrefersTheUploadedFile(t *testing.T) {
	for _, c := range []struct{ file, pasted, want string }{
		{"0123456789abcdef.jpg", "https://images.example/me.png", "/api/avatars/alice_1/0123456789abcdef.jpg"},
		{"0123456789abcdef.png", "", "/api/avatars/alice_1/0123456789abcdef.png"},
		{"", "https://images.example/me.png", "https://images.example/me.png"},
		{"", "", ""},
	} {
		if got := AvatarURL("alice_1", c.file, c.pasted); got != c.want {
			t.Errorf("AvatarURL(%q, %q) = %q, want %q", c.file, c.pasted, got, c.want)
		}
	}
}

// The directory's lists get the avatar from Streams, by the same rule as the channel's info.
func TestStreamsCarryTheAvatar(t *testing.T) {
	ct := newChannelTest(t)
	url := ct.upload("Alice_1", encodePNG(t, filled(80, 80, color.NRGBA{9, 9, 9, 255})))
	// bob_2 pasted a URL before uploads; admin_5 saved info with none.
	if _, err := ct.pool.Exec(t.Context(),
		"INSERT INTO channel_info (user_id, title, avatar_url) VALUES ($1, 'Old', 'https://images.example/bob.png'), ($2, 'New', '')",
		ct.users["bob_2"], ct.users["admin_5"]); err != nil {
		t.Fatal(err)
	}
	got, err := Streams(t.Context(), ct.pool, []string{"alice_1.hang", "bob_2.hang", "admin_5.hang", "nobody.hang"})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"alice_1.hang": url, "bob_2.hang": "https://images.example/bob.png", "admin_5.hang": ""}
	if len(got) != len(want) {
		t.Fatalf("Streams = %+v", got)
	}
	for broadcast, avatar := range want {
		if got[broadcast].AvatarURL != avatar {
			t.Errorf("%s: avatar %q, want %q", broadcast, got[broadcast].AvatarURL, avatar)
		}
	}
}

func TestAvatarJPEGOrientation(t *testing.T) {
	img := image.NewGray(image.Rect(0, 0, 96, 64))
	for y := 0; y < 64; y++ {
		for x := 0; x < 96; x++ {
			img.SetGray(x, y, color.Gray{uint8(30 + 60*(x/48+2*(y/32)))})
		}
	}
	raw := encodeJPEG(t, img)
	plain, err := makeAvatar(raw)
	if err != nil {
		t.Fatal(err)
	}
	withEXIF := func(tiff []byte) []byte {
		data := []byte{0xff, 0xd8, 0xff, 0xe1, 0, byte(len(tiff) + 8)}
		data = append(data, "Exif\x00\x00"...)
		data = append(data, tiff...)
		return append(data, raw[2:]...)
	}
	for i, want := range []string{"1234", "2143", "4321", "3412", "1324", "3142", "4231", "2413"} {
		tag := byte(i + 1)
		tiff := []byte{'I', 'I', 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, tag, 0, 0, 0, 0, 0, 0, 0}
		if tag%2 == 0 {
			tiff = []byte{'M', 'M', 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, tag, 0, 0, 0, 0, 0, 0}
		}
		out, err := makeAvatar(withEXIF(tiff))
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(out.data, []byte("Exif")) || (tag == 1 && out.file != plain.file) {
			t.Errorf("orientation %d retained metadata or changed identity", tag)
		}
		got, err := jpeg.Decode(bytes.NewReader(out.data))
		if err != nil {
			t.Fatal(err)
		}
		for j, q := range []byte(want) {
			v, _, _, _ := got.At(16+32*(j%2), 16+32*(j/2)).RGBA()
			if diff := int(v>>8) - (30 + 60*int(q-'1')); diff < -5 || diff > 5 {
				t.Errorf("orientation %d corner %d: got %d, want quadrant %c", tag, j, v>>8, q)
			}
		}
	}
	for i, tiff := range [][]byte{nil, {'I', 'I', 42, 0, 255, 255, 255, 255}, {'I', 'I', 42, 0, 8, 0, 0, 0, 255, 255, 18, 1}, {'I', 'I', 42, 0, 8, 0, 0, 0, 1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 9, 0, 0, 0}} {
		if out, err := makeAvatar(withEXIF(tiff)); err != nil || out.file != plain.file {
			t.Errorf("bad EXIF case %d changed output: %v", i, err)
		}
	}
}
