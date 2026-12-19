// Package watchurl writes and reads watch addresses. web/src/watch-url.ts is its twin in the
// web app, and deploy/tv/front.Caddyfile serves the app for the same paths.
//
// The broadcast of an ordinary channel, <channel>.hang, plays at /watch/<channel>, and its
// recordings at /watch/<channel>/recordings/<id>. Any other broadcast, and links made before
// those paths, use the query form, /?broadcast=…&recording=….
package watchurl

import (
	"maps"
	"net/url"
	"regexp"
	"strings"

	"github.com/subculture-collective/zaal/control/internal/channelname"
)

const recordingID = `[0-9]{8}T[0-9]{6}(?:\.[0-9]{1,9})?Z`

var (
	recordingName = regexp.MustCompile(`^` + recordingID + `$`)
	watchPath     = regexp.MustCompile(`^/watch/([a-z0-9_]{3,25})(?:/recordings/(` + recordingID + `))?/?$`)
)

// Path is the address on this site that plays q, which holds broadcast and, for a past
// broadcast, recording and any playback parameters such as t.
func Path(q url.Values) string {
	broadcast := q.Get("broadcast")
	if !channelname.ValidBroadcast(broadcast) {
		return "/?" + q.Encode()
	}
	rest := maps.Clone(q)
	rest.Del("broadcast")
	path := "/watch/" + strings.TrimSuffix(broadcast, ".hang")
	if recording := rest.Get("recording"); recordingName.MatchString(recording) {
		rest.Del("recording")
		path += "/recordings/" + recording
	}
	if len(rest) > 0 {
		path += "?" + rest.Encode()
	}
	return path
}

// Query returns the watch parameters of an address in either form. It reports false for a path
// that cannot play a stream. The caller checks the host, and which parameters are there.
func Query(u *url.URL) (url.Values, bool) {
	q := u.Query()
	switch u.Path {
	case "", "/", "/vod.html":
		return q, true
	}
	// The escaped path, so an encoded slash or letter is not a second spelling of an address.
	match := watchPath.FindStringSubmatch(u.EscapedPath())
	if match == nil {
		return nil, false
	}
	// The path names the stream; a query cannot point the same address somewhere else.
	q.Set("broadcast", match[1]+".hang")
	if match[2] != "" {
		q.Set("recording", match[2])
	}
	return q, true
}
