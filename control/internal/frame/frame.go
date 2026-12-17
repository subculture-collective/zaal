// Package frame decodes a keyframe from fragmented MP4 for stills and posters.
package frame

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os/exec"
	"time"
)

// Byte limits for media reads and cached images.
const (
	MaxMedia = 16 << 20
	MaxJPEG  = 2 << 20
)

var slots = make(chan struct{}, 2)

type output struct{ buf bytes.Buffer }

func (o *output) Write(p []byte) (int, error) {
	if o.buf.Len()+len(p) > MaxJPEG {
		return 0, errors.New("oversize JPEG")
	}
	return o.buf.Write(p)
}

// JPEG returns a 640-pixel-wide JPEG of the first keyframe.
func JPEG(ctx context.Context, init, media []byte) ([]byte, error) {
	if len(init) == 0 || len(init) > 1<<20 || len(media) == 0 || len(media) > MaxMedia {
		return nil, errors.New("invalid frame input size")
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	cmd := exec.CommandContext(ctx, "ffmpeg", "-hide_banner", "-loglevel", "error",
		"-threads", "1", "-skip_frame", "nokey", "-protocol_whitelist", "pipe", "-f", "mp4", "-i", "pipe:0",
		"-an", "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "5", "-threads", "1", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1")
	cmd.Env = []string{}
	cmd.Stdin = io.MultiReader(bytes.NewReader(init), bytes.NewReader(media))
	var out output
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return nil, err
	}
	if !bytes.HasPrefix(out.buf.Bytes(), []byte{0xff, 0xd8}) || !bytes.HasSuffix(out.buf.Bytes(), []byte{0xff, 0xd9}) {
		return nil, errors.New("missing JPEG")
	}
	return out.buf.Bytes(), nil
}
