package vod

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/time/rate"

	"github.com/subculture-collective/zaal/control/auth"
)

const downloadPath = recordingPath + "/download.mp4"

func TestOnlyTheStreamerAndAdminsDownload(t *testing.T) {
	ct := newManageTest(t)
	check := func(want map[string]int) {
		t.Helper()
		for who, code := range want {
			ct.status(t, who, http.MethodGet, downloadPath, "", code)
		}
	}
	check(map[string]int{"": 401, "x": 403, "owner": 200, "admin": 200})
	ct.status(t, "owner", http.MethodPatch, recordingPath, `{"hidden":true}`, http.StatusNoContent)
	check(map[string]int{"": 401, "x": 403, "owner": 200, "admin": 200})
	ct.status(t, "owner", http.MethodDelete, recordingPath, "", http.StatusNoContent)
	check(map[string]int{"": 401, "x": 403, "owner": 404, "admin": 404})
	ct.status(t, "owner", http.MethodGet, "/api/vods/alice.hang/20000101T000000Z/download.mp4", "", http.StatusNotFound)
}

func TestDownloadWaitsForTheEnd(t *testing.T) {
	ct := newManageTest(t)
	clipRecording(ct.m, 4, 4, false, ct.now)
	ct.status(t, "owner", http.MethodGet, downloadPath, "", http.StatusConflict)
}

func TestTooManyDownloads(t *testing.T) {
	ct := newManageTest(t)
	for range maxDownloads {
		ct.h.downloads <- struct{}{}
	}
	if w := ct.as("owner", http.MethodGet, downloadPath, ""); w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") == "" {
		t.Errorf("one too many: %d %v", w.Code, w.Header())
	}
	<-ct.h.downloads
	ct.status(t, "owner", http.MethodGet, downloadPath, "", http.StatusOK)
	if len(ct.h.downloads) != maxDownloads-1 {
		t.Errorf("%d places taken after a download, want %d", len(ct.h.downloads), maxDownloads-1)
	}
}

func TestDownloadCarriesOn(t *testing.T) {
	ct := newManageTest(t)
	whole := ct.as("owner", http.MethodGet, downloadPath, "")
	file := whole.Body.Bytes()
	header := whole.Header()
	if header.Get("Content-Length") != fmt.Sprint(len(file)) || header.Get("Content-Type") != "video/mp4" ||
		header.Get("Cache-Control") != "private, no-store" || header.Get("Accept-Ranges") != "bytes" ||
		!strings.HasPrefix(header.Get("Content-Disposition"), "attachment") {
		t.Fatalf("%d bytes, %v", len(file), header)
	}
	part := func(rng, etag string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, downloadPath, nil)
		req.Header.Set("Cookie", "__Host-session=owner")
		req.Header.Set("Range", rng)
		req.Header.Set("If-Range", etag)
		w := httptest.NewRecorder()
		ct.mux.ServeHTTP(w, req)
		return w
	}
	// From the head, from within a segment, and to the end.
	for _, from := range []int{0, 1, 100, len(file) / 3, len(file) / 2, len(file) - 1} {
		w := part(fmt.Sprintf("bytes=%d-", from), header.Get("ETag"))
		if w.Code != http.StatusPartialContent || !bytes.Equal(w.Body.Bytes(), file[from:]) {
			t.Errorf("from %d: %d, %d bytes of %d", from, w.Code, w.Body.Len(), len(file)-from)
		}
	}
	if w := part("bytes=5-", `"another"`); w.Code != http.StatusOK || w.Body.Len() != len(file) {
		t.Errorf("for another file: %d, %d bytes", w.Code, w.Body.Len())
	}
	if w := ct.as("owner", http.MethodHead, downloadPath, ""); w.Code != http.StatusOK || w.Body.Len() != 0 ||
		w.Header().Get("Content-Length") != fmt.Sprint(len(file)) {
		t.Errorf("HEAD: %d %v", w.Code, w.Header())
	}
}

// fileBoxes lists the boxes of a file, and fails unless they fill it.
func fileBoxes(t *testing.T, file []byte) (kinds []string, bodies [][]byte) {
	t.Helper()
	for len(file) > 0 {
		kind, body, ok := nextBox(file)
		if !ok {
			t.Fatalf("no box %d bytes before the end", len(file))
		}
		kinds, bodies = append(kinds, kind), append(bodies, body)
		file = file[8+len(body):]
	}
	return kinds, bodies
}

func TestJoinsPictureAndSound(t *testing.T) {
	ct := newManageTest(t)
	file := ct.as("owner", http.MethodGet, downloadPath, "").Body.Bytes()
	kinds, bodies := fileBoxes(t, file)
	if !slices.Equal(kinds[:3], []string{"ftyp", "moov", "sidx"}) {
		t.Fatalf("begins with %v", kinds[:3])
	}
	// Four segments of each, one fragment for each, numbered from 1, picture and sound in turn.
	var ids []uint32
	var starts []int64
	for i, kind := range kinds[3:] {
		if kind != "moof" {
			continue
		}
		moof := bodies[3+i]
		if n := binary.BigEndian.Uint32(child(moof, "mfhd")[4:]); n != uint32(len(ids)+1) {
			t.Errorf("fragment %d is numbered %d", len(ids)+1, n)
		}
		at, ok := readMoof(moof, defaults{})
		if !ok || kinds[3+i+1] != "mdat" {
			t.Fatalf("fragment %d: %v, before %s", len(ids)+1, ok, kinds[3+i+1])
		}
		ids = append(ids, binary.BigEndian.Uint32(descend(moof, "traf", "tfhd")[4:]))
		starts = append(starts, at.start)
	}
	if want := []uint32{1, 2, 1, 2, 1, 2, 1, 2}; !slices.Equal(ids, want) {
		t.Errorf("tracks %v, want %v", ids, want)
	}
	v, a := int64(videoSecond), int64(audioSecond)
	if want := []int64{0, 0, 4 * v, 4 * a, 8 * v, 8 * a, 12 * v, 12 * a}; !slices.Equal(starts, want) {
		t.Errorf("starts %v, want %v", starts, want)
	}
	// The index's entries, one for each segment of the picture, add up to the rest of the file.
	sidx := bodies[2]
	if n := binary.BigEndian.Uint16(sidx[30:]); n != 4 {
		t.Errorf("%d entries", n)
	}
	rest := len(file)
	for i := range 3 {
		rest -= 8 + len(bodies[i])
	}
	for i := range 4 {
		entry := sidx[32+12*i:]
		rest -= int(binary.BigEndian.Uint32(entry))
		if length := binary.BigEndian.Uint32(entry[4:]); length != 4*videoSecond {
			t.Errorf("entry %d lasts %d", i, length)
		}
	}
	if rest != 0 {
		t.Errorf("the entries are %d bytes short", rest)
	}
}

// Some players place a sample by what those before it last, so a missing piece must not pull the
// rest forward.
func TestBridgesAGap(t *testing.T) {
	ct := newManageTest(t)
	for _, rendition := range []string{"source", "audio"} {
		key := "rec/alice.hang/" + rec + "/" + rendition + "/index.json"
		var index Index
		if err := json.Unmarshal(ct.m.objects[key], &index); err != nil {
			t.Fatal(err)
		}
		index.Segments = slices.Delete(index.Segments, 1, 2)
		ct.m.objects[key], _ = json.Marshal(index)
	}
	kinds, bodies := fileBoxes(t, ct.as("owner", http.MethodGet, downloadPath, "").Body.Bytes())
	ends := map[uint32]int64{}
	for i, kind := range kinds {
		if kind != "moof" {
			continue
		}
		at, _ := readMoof(bodies[i], defaults{})
		id := binary.BigEndian.Uint32(descend(bodies[i], "traf", "tfhd")[4:])
		if at.start != ends[id] {
			t.Errorf("track %d: a fragment starts at %d, and those before it end at %d", id, at.start, ends[id])
		}
		ends[id] = at.start + at.duration
	}
	if want := map[uint32]int64{1: 16 * videoSecond, 2: 16 * audioSecond}; !maps.Equal(ends, want) {
		t.Errorf("ends %v, want %v", ends, want)
	}
}

func TestAFormatChangeIsRefused(t *testing.T) {
	ct := newManageTest(t)
	key := "rec/alice.hang/" + rec + "/audio/"
	var index Index
	if err := json.Unmarshal(ct.m.objects[key+"index.json"], &index); err != nil {
		t.Fatal(err)
	}
	index.Segments[2].Init = "init-bb.mp4"
	ct.m.objects[key+"index.json"], _ = json.Marshal(index)
	ct.m.objects[key+"init-bb.mp4"] = initSegment(box("Opus", make([]byte, 28)))
	ct.status(t, "owner", http.MethodGet, downloadPath, "", http.StatusUnprocessableEntity)
}

func TestSameDecoder(t *testing.T) {
	video := func(kind string, level byte) []byte {
		return initSegment(box(kind, make([]byte, 78), box("avcC", []byte{1, 0x64, 0, level, 0xff, 0xe0, 0})))
	}
	for _, c := range []struct {
		a, b []byte
		want bool
	}{
		{video("avc1", 31), video("avc1", 31), true},
		{video("avc1", 31), video("avc1", 40), false},
		// Its parameters come with the picture.
		{video("avc3", 31), video("avc3", 40), true},
		{video("avc3", 31), video("avc1", 31), false},
		{video("avc3", 31), audioInit(), false},
	} {
		if got := sameDecoder(c.a, c.b); got != c.want {
			t.Errorf("%q and %q: %v", c.a, c.b, got)
		}
	}
}

func TestTakesParametersFromThePicture(t *testing.T) {
	unit := func(data ...byte) []byte { return append([]byte{0, 0, 0, byte(len(data))}, data...) }
	entry := make([]byte, 78)
	init := initSegment(box("avc3", entry, box("avcC", []byte{1, 0x64, 0, 0x1f, 0xff, 0xe0, 0, 0xfd, 0xf8, 0xf8, 0}), box("pasp", make([]byte, 8))))
	sps, pps := []byte{0x67, 0x4d, 0x40, 0x28, 9}, []byte{0x68, 5}
	segment := append(box("moof"), box("mdat", unit(9, 0xf0), unit(sps...), unit(pps...), unit(0x65, 1, 2), unit(0x67, 1, 1, 1))...)
	stsd := descend(avc1(init, segment), sampleEntry...)
	kind, got, _ := nextBox(stsd[8:])
	want := slices.Concat([]byte{1, 0x4d, 0x40, 0x28, 0xff, 0xe1, 0, 5}, sps, []byte{1, 0, 2}, pps, []byte{0xfd, 0xf8, 0xf8, 0})
	if kind != "avc1" || !bytes.Equal(child(got[78:], "avcC"), want) || child(got[78:], "pasp") == nil {
		t.Errorf("%s % x, want % x", kind, child(got[78:], "avcC"), want)
	}
	// Nothing to take: left as it is.
	if got := avc1(init, append(box("moof"), box("mdat", unit(0x65, 1))...)); !bytes.Equal(got, init) {
		t.Error("changed without parameters")
	}
}

// ffmpegRecording stores a real recording of this many seconds in 1 s segments, whose picture
// begins half a second after its sound and goes through a filter. The segments with the missing
// numbers, from 0, are left out.
func ffmpegRecording(t *testing.T, m *memStore, seconds int, filter string, missing ...int) {
	t.Helper()
	for _, r := range []struct {
		name, kind string
		args       []string
	}{
		{"source", "video", []string{"-f", "lavfi", "-i", "testsrc=size=320x180:rate=30", "-vf", filter, "-fps_mode", "passthrough", "-c:v", "libx264", "-preset", "ultrafast", "-threads", "1", "-g", "30", "-bf", "0", "-output_ts_offset", "5.5"}},
		{"audio", "audio", []string{"-f", "lavfi", "-i", "sine=sample_rate=48000", "-c:a", "aac", "-output_ts_offset", "5"}},
	} {
		dir := t.TempDir()
		args := slices.Concat([]string{"-loglevel", "error"}, r.args, []string{"-t", strconv.Itoa(seconds),
			"-f", "hls", "-hls_time", "1", "-hls_segment_type", "fmp4", "-hls_playlist_type", "vod", "-hls_flags", "independent_segments",
			"-hls_segment_options", "movflags=+frag_discont", "-hls_segment_filename", filepath.Join(dir, "%06d.m4s"), filepath.Join(dir, "x.m3u8")})
		if out, err := exec.Command("ffmpeg", args...).CombinedOutput(); err != nil {
			t.Fatalf("ffmpeg: %v\n%s", err, out)
		}
		init, err := os.ReadFile(filepath.Join(dir, "init.mp4"))
		if err != nil {
			t.Fatal(err)
		}
		base := "rec/alice.hang/" + rec + "/" + r.name + "/"
		m.objects[base+"init-aa.mp4"] = init
		var segments []Segment
		files, _ := filepath.Glob(filepath.Join(dir, "*.m4s"))
		for i, name := range files {
			if slices.Contains(missing, i) {
				continue
			}
			data, err := os.ReadFile(name)
			if err != nil {
				t.Fatal(err)
			}
			// The recorder writes moof and mdat pairs alone.
			for {
				kind, body, ok := nextBox(data)
				if !ok || kind == "moof" {
					break
				}
				data = data[8+len(body):]
			}
			found, ok := readFragments(data, readDefaults(init))
			if !ok {
				t.Fatalf("%s: unreadable", name)
			}
			timescale := int64(binary.BigEndian.Uint32(descend(init, "moov", "trak", "mdia", "mdhd")[12:]))
			s := Segment{URI: filepath.Base(name), Init: "init-aa.mp4", Timescale: timescale, Start: found[0].start, Bytes: int64(len(data))}
			for _, f := range found {
				s.Duration += f.duration
			}
			segments = append(segments, s)
			m.objects[base+s.URI] = data
		}
		index, _ := json.Marshal(Index{Broadcast: "alice.hang", Track: r.name, Kind: r.kind, Segments: segments, Ended: true})
		m.objects[base+"index.json"] = index
	}
}

func TestFFmpegReadsADownload(t *testing.T) {
	for _, tool := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(tool); err != nil {
			t.Skip("no " + tool)
		}
	}
	for _, c := range []struct {
		filter  string
		missing []int
		// picture is when the first one shows.
		picture float64
	}{
		// ffmpeg writes no durations for a steady picture, so its late start takes an edit list.
		{"null", nil, 0.5},
		{"null", []int{1, 2}, 0.5},
		// The recorder writes them for every picture, as ffmpeg does for an unsteady one. The
		// first is then shown from the start, for longer.
		{"select='mod(n,7)-3'", nil, 0},
		{"select='mod(n,7)-3'", []int{1, 2}, 0},
	} {
		m, h := newTest(t)
		h.WithUsers(func(*http.Request) (*auth.User, error) { return &auth.User{Name: "alice", Role: auth.Streamer}, nil })
		ffmpegRecording(t, m, 5, c.filter, c.missing...)
		w := serve(h, downloadPath, nil)
		if w.Code != http.StatusOK {
			t.Fatalf("%d %s", w.Code, w.Body)
		}
		name := filepath.Join(t.TempDir(), "download.mp4")
		if err := os.WriteFile(name, w.Body.Bytes(), 0o600); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("ffmpeg", "-v", "warning", "-xerror", "-i", name, "-f", "null", "-").CombinedOutput(); err != nil || len(out) > 0 {
			t.Errorf("ffmpeg, %s without segments %v: %v\n%s", c.filter, c.missing, err, out)
		}
		if got := bytes.Contains(w.Body.Bytes(), []byte("elst")); got != (c.picture > 0) {
			t.Errorf("%s: an edit list: %v", c.filter, got)
		}
		// The first and last picture and sound are where they were, the second picture too.
		for stream, want := range map[string][3]float64{"v": {c.picture, 0.533, 5.467}, "a": {0, 0.021, 5}} {
			out, err := exec.Command("ffprobe", "-v", "error", "-select_streams", stream, "-show_entries", "packet=pts_time", "-of", "csv=p=0", name).Output()
			if err != nil {
				t.Fatal(err)
			}
			times := strings.Fields(strings.ReplaceAll(string(out), ",", " "))
			for i, at := range []string{times[0], times[1], times[len(times)-1]} {
				if got, _ := strconv.ParseFloat(at, 64); got < want[i]-0.05 || got > want[i]+0.05 {
					t.Errorf("%s %s without segments %v: %s, want %v", c.filter, stream, c.missing, at, want[i])
				}
			}
		}
	}
}

func TestDownloadsShareAPace(t *testing.T) {
	ct := newManageTest(t)
	size := ct.as("owner", http.MethodGet, downloadPath, "").Body.Len()
	// Slow enough for two of them to take a fifth of a second.
	ct.h.pace.SetLimit(rate.Limit(10 * size))
	ct.h.pace.AllowN(time.Now(), int(ct.h.pace.Tokens()))
	start := time.Now()
	var both sync.WaitGroup
	for range 2 {
		both.Go(func() { ct.as("owner", http.MethodGet, downloadPath, "") })
	}
	both.Wait()
	if took := time.Since(start); took < 150*time.Millisecond {
		t.Errorf("two downloads took %v", took)
	}
}
