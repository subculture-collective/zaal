package vod

// A finished recording as one MP4 file, for its streamer to keep past the time the platform
// keeps it (#896): the source picture and the sound, made from the stored segments as it is sent.

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"slices"
	"time"

	"golang.org/x/time/rate"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/s3"
)

const (
	// downloadRate is what all downloads together may send, in bytes a second: 50 Mbit/s, a
	// twentieth of a 1 Gbit/s uplink, so that they take little from the people watching live. An
	// hour of 3 Mbit/s video is then four minutes.
	downloadRate rate.Limit = 50_000_000 / 8
	// downloadBurst is the most sent at once, and more than one Read asks for.
	downloadBurst = 256 << 10
	// maxDownloads is how many run at a time. Each holds a segment in memory.
	maxDownloads = 16
	// downloadStall is how long a browser may take none of it, as when its user has paused it,
	// before the connection is closed. The browser then asks for the rest.
	downloadStall  = time.Minute
	audioRendition = "audio"
)

// download answers GET /api/vods/{broadcast}/{recording}/download.mp4 for the channel's streamer
// and admins, whole or a range.
func (h *Handler) download(w http.ResponseWriter, r *http.Request) {
	if h.store == nil {
		h.fail(w, r, &httpError{http.StatusServiceUnavailable, "recordings are not configured"})
		return
	}
	broadcast, recording, err := pathParts(r)
	if err == nil {
		err = h.mayDownload(r, broadcast)
	}
	if err == nil {
		err = h.finishedForManaging(r.Context(), broadcast, recording)
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	select {
	case h.downloads <- struct{}{}:
		defer func() { <-h.downloads }()
	default:
		w.Header().Set("Retry-After", "60")
		h.fail(w, r, &httpError{http.StatusServiceUnavailable, "too many downloads now; try again in a minute"})
		return
	}
	file, err := h.joined(r.Context(), broadcast, recording)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	// A deadline outlives its request on a connection that is kept.
	conn := http.NewResponseController(w)
	defer func() { _ = conn.SetWriteDeadline(time.Time{}) }()
	header := w.Header()
	header.Set("Content-Type", "video/mp4")
	header.Set("Content-Disposition", "attachment")
	header.Set("Cache-Control", "private, no-store")
	header.Set("ETag", `"`+file.sum()+`"`)
	http.ServeContent(w, r, "", time.Time{}, h.reader(r.Context(), broadcast, recording, file, func() {
		_ = conn.SetWriteDeadline(time.Now().Add(downloadStall))
	}))
}

// sum names the file by its head, which has every segment's size and time.
func (f *joined) sum() string { return fmt.Sprintf("%x", sha256.Sum256(f.head)) }

// reader reads the file of a recording at the pace that all of them share. It calls sending
// before each part, if not nil.
func (h *Handler) reader(ctx context.Context, broadcast, recording string, file *joined, sending func()) *joinedReader {
	return &joinedReader{
		joined: file,
		part:   -1,
		load: func(rendition string, s Segment) ([]byte, error) {
			key := h.folder(broadcast, recording, rendition) + s.URI
			data, _, err := h.store.ReadAll(ctx, key, s.Bytes)
			if err == nil && int64(len(data)) != s.Bytes {
				err = fmt.Errorf("%s: %d bytes, and %d in the index", key, len(data), s.Bytes)
			}
			return data, err
		},
		pace: func(n int) error {
			if sending != nil {
				sending()
			}
			return h.pace.WaitN(ctx, n)
		},
	}
}

// mayDownload refuses all but the channel's streamer and admins.
func (h *Handler) mayDownload(r *http.Request, broadcast string) error {
	u, err := h.viewer(r)
	switch {
	case err != nil:
		return err
	case u == nil:
		return &httpError{http.StatusUnauthorized, "sign in first"}
	case u.Role != auth.Admin && !ownsStream(u, broadcast):
		return &httpError{http.StatusForbidden, "only the channel's streamer can download its recordings"}
	}
	return nil
}

func (h *Handler) folder(broadcast, recording, rendition string) string {
	return h.prefix + broadcast + "/" + recording + "/" + rendition + "/"
}

// joined lays out the file of a finished recording.
func (h *Handler) joined(ctx context.Context, broadcast, recording string) (*joined, error) {
	key := "joined " + h.folder(broadcast, recording, "")
	if v, ok := h.cached(key); ok {
		return v.(*joined), nil
	}
	index, err := h.finishedIndex(ctx, broadcast, recording, sourceRendition)
	if err != nil {
		return nil, err
	}
	video := joinTrack{rendition: sourceRendition, segments: index.Segments}
	if video.init, err = h.oneInit(ctx, broadcast, recording, video); err != nil {
		return nil, err
	}
	first, _, err := h.store.ReadAll(ctx, h.folder(broadcast, recording, sourceRendition)+video.segments[0].URI, video.segments[0].Bytes)
	if err != nil {
		return nil, err
	}
	video.init = avc1(video.init, first)
	run := descend(first, "moof", "traf", "trun")
	video.timed = len(run) >= 4 && run[2]&1 != 0

	audio := joinTrack{rendition: audioRendition}
	index, finished, err := h.index(ctx, broadcast, recording, audioRendition)
	switch {
	case errors.Is(err, s3.ErrNotFound):
		// A broadcast without sound.
	case err != nil:
		return nil, err
	case !finished:
		return nil, &httpError{http.StatusConflict, "the sound of this broadcast is still being saved; try again in a few minutes"}
	case len(index.Segments) > 0:
		audio.segments = index.Segments
		if audio.init, err = h.oneInit(ctx, broadcast, recording, audio); err != nil {
			return nil, err
		}
	}
	file := join(video, audio)
	h.keep(key, file, finishedTTL)
	return file, nil
}

// oneInit returns the initialization segment that serves the whole of a track. One that changed
// so much part way that a file with a single one cannot hold it is refused.
func (h *Handler) oneInit(ctx context.Context, broadcast, recording string, t joinTrack) ([]byte, error) {
	var names []string
	var init []byte
	for _, s := range t.segments {
		if slices.Contains(names, s.Init) {
			continue
		}
		names = append(names, s.Init)
		data, _, err := h.store.ReadAll(ctx, h.folder(broadcast, recording, t.rendition)+s.Init, initLimit)
		if err != nil {
			return nil, err
		}
		if init == nil {
			init = data
		} else if s.Timescale != t.timescale() || !sameDecoder(init, data) {
			return nil, &httpError{http.StatusUnprocessableEntity,
				"this broadcast changed its picture or sound format part way, so it cannot be one file"}
		}
	}
	return init, nil
}

// joinedReader reads the file from any place, loading the segments as it comes to them.
type joinedReader struct {
	*joined
	load func(rendition string, s Segment) ([]byte, error)
	// pace waits until n bytes may be sent.
	pace func(n int) error

	at int64
	// part is the number of the segment in data, or -1.
	part int
	data []byte
}

func (f *joinedReader) Seek(offset int64, whence int) (int64, error) {
	switch whence {
	case io.SeekCurrent:
		offset += f.at
	case io.SeekEnd:
		offset += f.size
	}
	f.at = offset
	return offset, nil
}

func (f *joinedReader) Read(p []byte) (int, error) {
	if f.at >= f.size {
		return 0, io.EOF
	}
	rest := f.head
	if f.at < int64(len(rest)) {
		rest = rest[f.at:]
	} else {
		n, found := slices.BinarySearchFunc(f.parts, f.at, func(part joinPart, at int64) int {
			switch {
			case part.at+part.size <= at:
				return -1
			case part.at > at:
				return 1
			}
			return 0
		})
		if !found {
			return 0, io.ErrUnexpectedEOF
		}
		if n != f.part {
			t, s := f.tracks[f.parts[n].track], f.parts[n].segment
			data, err := f.load(t.rendition, t.segments[s])
			if err == nil {
				data, err = f.place(data, n)
			}
			if err != nil {
				// The answer has begun, so a browser only sees it end early.
				if !errors.Is(err, context.Canceled) {
					log.Printf("vod: download: %s segment %d: %v", t.rendition, s+1, err)
				}
				return 0, err
			}
			f.part, f.data = n, data
		}
		rest = f.data[f.at-f.parts[n].at:]
	}
	n := copy(p[:min(len(p), downloadBurst)], rest)
	if err := f.pace(n); err != nil {
		return 0, err
	}
	f.at += int64(n)
	return n, nil
}
