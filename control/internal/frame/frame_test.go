package frame

import (
	"bytes"
	"image/jpeg"
	"os/exec"
	"testing"
)

func TestJPEG(t *testing.T) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		t.Skip("no ffmpeg")
	}
	data, err := exec.Command("ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=size=320x180", "-frames:v", "1", "-c:v", "mpeg4", "-threads", "1", "-movflags", "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1").Output()
	if err != nil {
		t.Fatal(err)
	}
	i := bytes.Index(data, []byte("moof")) - 4
	if i <= 0 {
		t.Fatal("no fragment")
	}
	b, err := JPEG(t.Context(), data[:i], data[i:])
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(b))
	if err != nil || cfg.Width != 640 || cfg.Height != 360 {
		t.Fatalf("JPEG %v %v", cfg, err)
	}
}

func TestFrameBounds(t *testing.T) {
	if _, err := JPEG(t.Context(), []byte{1}, make([]byte, 16<<20+1)); err == nil {
		t.Fatal("accepted oversized segment")
	}
	var out output
	if _, err := out.Write(make([]byte, 2<<20+1)); err == nil {
		t.Fatal("accepted oversized image")
	}
}
