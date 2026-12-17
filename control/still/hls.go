package still

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/subculture-collective/zaal/control/internal/frame"
)

var (
	missing    = errors.New("playlist missing")
	invalid    = errors.New("invalid local HLS input")
	resolution = regexp.MustCompile(`[:,]RESOLUTION=[0-9]+x([0-9]+)(,|$)`)
	mapURI     = regexp.MustCompile(`[:,]URI="([^"]+)"`)
	relative   = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*$`)
)

func local(template string) bool {
	u, err := url.Parse(template)
	return err == nil && net.ParseIP(u.Hostname()).IsLoopback() &&
		template == "http://"+u.Host+"/{broadcast}/index.m3u8"
}

// The packager emits relative file names, sometimes under a rung directory.
// Never let a playlist choose an authority or climb out of the broadcast.
func resolve(base, name string) (string, error) {
	if !relative.MatchString(name) {
		return "", invalid
	}
	return base[:strings.LastIndexByte(base, '/')+1] + name, nil
}

var client = http.Client{Transport: &http.Transport{MaxConnsPerHost: 4}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func fetch(ctx context.Context, address string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		return nil, missing
	}
	if resp.StatusCode != 200 {
		return nil, invalid
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || int64(len(b)) > limit {
		return nil, invalid
	}
	return b, nil
}

func variant(master string) string {
	best, height := "", 0
	lines := strings.Split(master, "\n")
	for i, line := range lines {
		if !strings.HasPrefix(line, "#EXT-X-STREAM-INF:") || i+1 == len(lines) {
			continue
		}
		if m := resolution.FindStringSubmatch(strings.TrimSpace(line)); m != nil {
			h, _ := strconv.Atoi(m[1])
			if h >= 360 && (height == 0 || h < height) {
				best, height = strings.TrimSpace(lines[i+1]), h
			}
		}
	}
	return best
}

func newest(media string) (init, segment string) {
	var current string
	full := false
	for line := range strings.Lines(media) {
		line = strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(line, "#EXT-X-MAP:"):
			current = ""
			if m := mapURI.FindStringSubmatch(line); m != nil {
				current = m[1]
			}
		case strings.HasPrefix(line, "#EXTINF:"):
			full = true
		case full && line != "" && !strings.HasPrefix(line, "#"):
			init, segment = current, line
			full = false
		}
	}
	return
}

// Only the per-broadcast grab goroutine accesses this cache.
type source struct {
	initURL, last string
	init          []byte
}

func (s *source) grab(ctx context.Context, master string, decode func(context.Context, []byte, []byte) ([]byte, error)) ([]byte, error) {
	b, err := fetch(ctx, master, 1<<20)
	if err != nil {
		return nil, err
	}
	playlist, err := resolve(master, variant(string(b)))
	if err != nil {
		return nil, err
	}
	b, err = fetch(ctx, playlist, 1<<20)
	if err != nil {
		return nil, err
	}
	init, seg := newest(string(b))
	media, err := resolve(playlist, seg)
	if err != nil || media == s.last {
		return nil, err
	}
	address, err := resolve(playlist, init)
	if err != nil {
		return nil, err
	}
	if address != s.initURL {
		data, err := fetch(ctx, address, 1<<20)
		if err != nil {
			return nil, invalid
		}
		s.initURL, s.init = address, data
	}
	data, err := fetch(ctx, media, frame.MaxMedia)
	if err != nil {
		return nil, invalid
	}
	jpeg, err := decode(ctx, s.init, data)
	if err == nil {
		s.last = media
	}
	return jpeg, err
}
