// Package cliproom queues viewer links without fetching them.
package cliproom

import (
	"errors"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/watchurl"
)

var (
	videoID  = regexp.MustCompile(`^[a-zA-Z0-9_-]{11}$`)
	clipID   = regexp.MustCompile(`^[a-zA-Z0-9_-]{12}$`)
	twitchID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)
	invalid  = errors.New("send a Zaal clip, timed recording, YouTube video or Twitch clip link.")
)

// legacyLink is the address an item had before clips and recordings had paths of their own.
func legacyLink(canonical, kind string) string {
	if kind == "clip" {
		return strings.Replace(canonical, "/clips/", "/clip.html?id=", 1)
	}
	u, err := url.Parse(canonical)
	if kind != "recording" || err != nil {
		return canonical
	}
	q, ok := watchurl.Query(u)
	if !ok {
		return canonical
	}
	return u.Scheme + "://" + u.Host + "/?broadcast=" + q.Get("broadcast") + "&recording=" + q.Get("recording") + "&t=" + q.Get("t")
}

// Keep only the media identity. A short URL and a watch URL should vote
// for the same video, and tracking parameters should never be stored.
func link(public, raw string) (string, string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Hostname() == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return "", "", invalid
	}
	site, err := url.Parse(public)
	if err != nil {
		return "", "", invalid
	}
	q := u.Query()
	if strings.EqualFold(u.Host, site.Host) && u.Scheme == site.Scheme {
		switch u.Path {
		case "/clip.html":
			if id := q.Get("id"); clipID.MatchString(id) {
				return site.Scheme + "://" + site.Host + "/clips/" + id, "clip", nil
			}
		}
		if strings.HasPrefix(u.Path, "/clips/") {
			if id := strings.TrimPrefix(u.Path, "/clips/"); clipID.MatchString(id) {
				return site.Scheme + "://" + site.Host + "/clips/" + id, "clip", nil
			}
		}
		watch, ok := watchurl.Query(u)
		if !ok {
			return "", "", invalid
		}
		recording, broadcast := watch.Get("recording"), watch.Get("broadcast")
		_, dateErr := time.Parse("20060102T150405Z", recording)
		if dateErr != nil || !channelname.ValidBroadcast(broadcast) {
			return "", "", invalid
		}
		seconds, err := strconv.ParseUint(watch.Get("t"), 10, 32)
		if err != nil {
			return "", "", errors.New("include a recording time in seconds using t= on the link.")
		}
		path := watchurl.Path(url.Values{"broadcast": {broadcast}, "recording": {recording}, "t": {strconv.FormatUint(seconds, 10)}})
		return site.Scheme + "://" + site.Host + path, "recording", nil
	}
	parts := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
	var video, clip string
	switch strings.ToLower(u.Host) {
	case "www.youtube.com", "youtube.com", "m.youtube.com":
		if u.Path == "/watch" {
			video = q.Get("v")
		} else if len(parts) == 2 && parts[0] == "shorts" {
			video = parts[1]
		}
	case "youtu.be":
		if len(parts) == 1 {
			video = parts[0]
		}
	case "clips.twitch.tv":
		if len(parts) == 1 && parts[0] != "embed" {
			clip = parts[0]
		}
	case "twitch.tv", "www.twitch.tv":
		if len(parts) == 3 && parts[0] != "" && parts[1] == "clip" {
			clip = parts[2]
		}
	default:
		return "", "", errors.New("unsupported host. Use Zaal, YouTube or Twitch clips.")
	}
	if videoID.MatchString(video) {
		return "https://www.youtube.com/watch?v=" + video, "youtube", nil
	}
	if twitchID.MatchString(clip) {
		return "https://clips.twitch.tv/" + clip, "twitch", nil
	}
	return "", "", invalid
}
