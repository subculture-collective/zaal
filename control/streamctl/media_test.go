package streamctl

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"testing"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/testbucket"
)

func TestLibrary(t *testing.T) {
	ctx := t.Context()
	db := commandDB.Pool(t)
	u := &auth.User{Name: "Alice", Role: auth.Streamer}
	if err := db.QueryRow(ctx, "INSERT INTO users(email,name,password_hash,role) VALUES('a@example.com','Alice','x','streamer') RETURNING id").Scan(&u.ID); err != nil {
		t.Fatal(err)
	}
	bucket := testbucket.Bucket{}
	h := Handler{DB: db, Store: bucket, User: func(*http.Request) (*auth.User, error) { return u, nil }, Publish: func(string, string, string) {}}
	mux := http.NewServeMux()
	h.Routes(mux)
	const path = "/api/channels/alice/media?name=test.png"
	call := func(method, path string, body io.Reader, want int) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, path, body)
		r.Header.Set("Content-Type", "image/png")
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return w
	}
	call("PUT", path, strings.NewReader("<svg/>"), 415)
	call("PUT", path, bytes.NewReader([]byte("\x1a\x45\xdf\xa3fake")), 415)
	call("PUT", path, io.LimitReader(zeros{}, maxMedia+1), 413)
	if len(bucket) != 0 {
		t.Fatal("invalid upload stored")
	}
	var b bytes.Buffer
	if err := png.Encode(&b, image.NewRGBA(image.Rect(0, 0, 8, 8))); err != nil {
		t.Fatal(err)
	}
	var got item
	if err := json.Unmarshal(call("PUT", path, bytes.NewReader(b.Bytes()), 201).Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(bucket["media/alice/"+got.File], b.Bytes()) || !strings.Contains(call("GET", path, nil, 200).Body.String(), got.File) {
		t.Fatal("missing file")
	}
	url := "/api/media/" + got.File
	if !bytes.Equal(call("GET", url, nil, 200).Body.Bytes(), b.Bytes()) {
		t.Fatal("missing media bytes")
	}
	call("POST", "/api/channels/alice/commands", strings.NewReader(`{"action":"play","value":"`+got.File+`"}`), 200)
	var layer string
	if err := db.QueryRow(ctx, "SELECT mix_layers->>'media' FROM users WHERE id=$1", u.ID).Scan(&layer); err != nil || layer != url {
		t.Fatalf("%s %v", layer, err)
	}
	if _, err := db.Exec(ctx, "DELETE FROM users WHERE id=$1", u.ID); err != nil {
		t.Fatal(err)
	}
	call("GET", url, nil, 404)
	if err := h.cleanBatch(ctx); err != nil || len(bucket) > 0 {
		t.Fatalf("cleanup %v: %d objects", err, len(bucket))
	}
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) { clear(p); return len(p), nil }

func TestVideo(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("no ffmpeg")
	}
	for ext, codec := range map[string]string{"webm": "libvpx", "mp4": "libx264"} {
		args := []string{"-loglevel", "error", "-f", "lavfi", "-i", "color=size=32x32", "-frames:v", "1", "-threads", "1", "-c:v", codec}
		if ext == "mp4" {
			args = append(args, "-movflags", "frag_keyframe+empty_moov")
		}
		data, err := exec.Command("ffmpeg", append(args, "-f", ext, "pipe:1")...).Output()
		if err != nil {
			t.Fatal(err)
		}
		if mime, _ := mediaType(t.Context(), data); mime != "video/"+ext {
			t.Errorf("%s: %q", ext, mime)
		}
	}
}
