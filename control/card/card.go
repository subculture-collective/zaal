// Package card puts link preview tags in the web app's entry page, for readers that run no
// JavaScript: a channel, its stream, a recording or a clip gets a title, description, canonical
// address and picture of its own. See control/README.md.
//
// It knows only what a signed-out visitor may see. Anything else, whether missing, deleted or
// hidden, gets the page exactly as it was built, so the answer does not say which it was.
package card

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/subculture-collective/zaal/control/channel"
	"github.com/subculture-collective/zaal/control/directory"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/watchurl"
	"github.com/subculture-collective/zaal/control/vod"
)

// Prefix goes before the visitor's own path in a request from the web front.
const Prefix = "/card"

const (
	// timeout is under the front's response_header_timeout (deploy/tv/front.Caddyfile).
	timeout = 800 * time.Millisecond
	// liveWait is how long the directory has to say what is live. Its reading is shared and can
	// wait on the relay; without it the card just does not say that the stream is live.
	liveWait = 200 * time.Millisecond
	// slots bounds the cards made at once, so a crowd of crawlers cannot take the database's
	// connections. Beyond it the front serves the plain page.
	slots          = 8
	maxEntry       = 1 << 20
	maxDescription = 200

	// What web/index.html keeps its own tags between.
	startMark = "<!-- card -->"
	endMark   = "<!-- /card -->"
)

// position is a playback position as the share menu writes it: whole seconds.
var position = regexp.MustCompile(`^[1-9][0-9]{0,5}$`)

// Config configures a Handler.
type Config struct {
	DB *pgxpool.Pool
	// Entry is the file of the built app's index.html. It is read on every request: a web-only
	// deploy replaces it, with new asset names, while controld runs.
	Entry string
	// PublicURL is the site's origin. Every address in a card starts with it.
	PublicURL string
	// Live returns the live channels; see directory.Directory.Live.
	Live func(context.Context) ([]directory.Channel, error)
	// Recording and Clip return what anyone may see, or nil; see vod.Handler.Public and
	// vod.Clips.Public.
	Recording func(ctx context.Context, broadcast, id string) (*vod.Recording, error)
	Clip      func(ctx context.Context, id string) (*vod.Clip, error)
}

// Handler serves the entry page with a card.
type Handler struct {
	cfg  Config
	busy chan struct{}
}

// New returns a Handler.
func New(cfg Config) *Handler {
	cfg.PublicURL = strings.TrimRight(cfg.PublicURL, "/")
	return &Handler{cfg: cfg, busy: make(chan struct{}, slots)}
}

// Routes adds the endpoint to mux.
func (h *Handler) Routes(mux *http.ServeMux) {
	mux.Handle("GET "+Prefix+"/", http.StripPrefix(Prefix, h))
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	select {
	case h.busy <- struct{}{}:
		defer func() { <-h.busy }()
	default:
		unavailable(w)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	page, err := h.page(ctx, r.URL)
	if err != nil {
		if r.Context().Err() == nil {
			log.Printf("card: %v", err)
		}
		unavailable(w)
		return
	}
	header := w.Header()
	header.Set("Content-Type", "text/html; charset=utf-8")
	// As the front's static entry: kept, but checked every time. There is no Last-Modified,
	// because a card can change while the file does not.
	header.Set("Cache-Control", "no-cache")
	header.Set("ETag", fmt.Sprintf(`"%x"`, sha256.Sum256(page)))
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(page))
}

// unavailable makes the front serve the plain page.
func unavailable(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	http.Error(w, "no card now", http.StatusServiceUnavailable)
}

// page is the entry page for an address, with its card if it has one.
func (h *Handler) page(ctx context.Context, u *url.URL) ([]byte, error) {
	file, err := os.Open(h.cfg.Entry)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	entry, err := io.ReadAll(io.LimitReader(file, maxEntry+1))
	if err != nil {
		return nil, err
	}
	before, rest, ok := bytes.Cut(entry, []byte(startMark))
	_, after, closed := bytes.Cut(rest, []byte(endMark))
	if !ok || !closed || len(entry) > maxEntry {
		return nil, fmt.Errorf("%s: no card marks", h.cfg.Entry)
	}
	c, err := h.card(ctx, u)
	if err != nil {
		return nil, err
	}
	if c == nil {
		return entry, nil
	}
	return bytes.Join([][]byte{before, []byte(h.tags(c)), after}, nil), nil
}

// card is what a page says about itself. Its strings are plain text.
type card struct {
	title, description string
	// path and image are addresses on this site, starting with a slash. An empty image is
	// the branded one.
	path, image, alt string
	// small is set when the image is an avatar, not a wide picture.
	small bool
}

// card returns the card of an address, or nil if a signed-out visitor would find nothing there.
func (h *Handler) card(ctx context.Context, u *url.URL) (*card, error) {
	path := strings.TrimSuffix(u.Path, "/")
	if name, ok := strings.CutPrefix(path, "/@"); ok {
		return h.channelCard(ctx, name)
	}
	if id, ok := strings.CutPrefix(path, "/clips/"); ok {
		return h.clipCard(ctx, id)
	}
	if !strings.HasPrefix(path, "/watch/") {
		return nil, nil
	}
	q, ok := watchurl.Query(u)
	if !ok {
		return nil, nil
	}
	if q.Get("recording") != "" {
		return h.recordingCard(ctx, q)
	}
	return h.streamCard(ctx, q.Get("broadcast"))
}

// streamer is a channel as its page shows it.
type streamer struct {
	name, title, category, about, avatar string
	mature                               bool
}

// streamer returns the channel of that name, or nil.
func (h *Handler) streamer(ctx context.Context, name string) (*streamer, error) {
	if !channelname.Valid(name) {
		return nil, nil
	}
	var s streamer
	var file string
	err := h.cfg.DB.QueryRow(ctx, `SELECT u.name, coalesce(c.title, ''), coalesce(c.category, ''),
		coalesce(c.about, ''), coalesce(c.avatar_file, ''), coalesce(c.mature, false)
		FROM users u LEFT JOIN channel_info c ON c.user_id = u.id
		WHERE lower(u.name) = $1 AND u.role IN ('streamer', 'admin')`, name).
		Scan(&s.name, &s.title, &s.category, &s.about, &file, &s.mature)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	// Only an uploaded avatar: an old pasted one is on someone else's site.
	if file != "" {
		s.avatar = channel.AvatarURL(name, file, "")
	}
	return &s, nil
}

func (h *Handler) channelCard(ctx context.Context, name string) (*card, error) {
	s, err := h.streamer(ctx, name)
	if s == nil {
		return nil, err
	}
	c := &card{
		title:       s.name + " on Zaal",
		description: s.about,
		path:        "/@" + name,
	}
	if c.description == "" {
		c.description = "Live streams, past broadcasts and clips from " + s.name + " on Zaal."
	}
	if s.avatar != "" {
		c.small = true
		s.picture(c, s.avatar, s.name+"'s avatar")
	}
	return c, nil
}

func (h *Handler) streamCard(ctx context.Context, broadcast string) (*card, error) {
	s, err := h.streamer(ctx, strings.TrimSuffix(broadcast, ".hang"))
	if s == nil {
		return nil, err
	}
	c := &card{path: watchurl.Path(url.Values{"broadcast": {broadcast}})}
	live := h.live(ctx, broadcast)
	if live == nil {
		// Offline, or not known now: say neither.
		c.title = s.name + " on Zaal"
		c.description = "Watch " + s.name + "'s live streams and past broadcasts on Zaal."
		return c, nil
	}
	c.title = s.headline(s.title, s.name+" is live")
	c.description = s.describe(s.name+" is live on Zaal.", s.category)
	s.picture(c, live.Still, "A still from "+s.name+"'s stream")
	return c, nil
}

func (h *Handler) recordingCard(ctx context.Context, q url.Values) (*card, error) {
	broadcast, id := q.Get("broadcast"), q.Get("recording")
	s, err := h.streamer(ctx, strings.TrimSuffix(broadcast, ".hang"))
	if s == nil {
		return nil, err
	}
	recording, err := h.cfg.Recording(ctx, broadcast, id)
	if recording == nil {
		return nil, err
	}
	// Only these parameters: the address may carry anything else.
	address := url.Values{"broadcast": {broadcast}, "recording": {id}}
	if t := q.Get("t"); position.MatchString(t) {
		address.Set("t", t)
	}
	what := "A past broadcast by " + s.name
	if recording.StartedAt != nil {
		what += ", streamed on " + recording.StartedAt.UTC().Format("2 January 2006")
	}
	c := &card{
		title:       s.headline(recording.Title, "Past broadcast"),
		description: s.describe(what+".", recording.Category),
		path:        watchurl.Path(address),
	}
	s.picture(c, recording.Poster, "A still from "+s.name+"'s past broadcast")
	return c, nil
}

func (h *Handler) clipCard(ctx context.Context, id string) (*card, error) {
	clip, err := h.cfg.Clip(ctx, id)
	if clip == nil {
		return nil, err
	}
	// A ladder such as live.hang/transcode.hang belongs to its stream's channel.
	broadcast, _, _ := strings.Cut(clip.Broadcast, "/")
	s, err := h.streamer(ctx, strings.TrimSuffix(broadcast, ".hang"))
	if s == nil {
		return nil, err
	}
	seconds := max(1, (clip.DurationMS+500)/1000)
	c := &card{
		title:       s.headline(clip.Title, "Clip"),
		description: s.describe("A "+strconv.FormatInt(seconds, 10)+" s clip of "+s.name+", made by "+clip.By+".", clip.Category),
		path:        "/clips/" + clip.ID,
	}
	s.picture(c, clip.Poster, "A still from the clip")
	return c, nil
}

// headline is a title with the channel after it.
func (s *streamer) headline(title, otherwise string) string {
	if title == "" {
		title = otherwise
	}
	return title + " · " + s.name + " on Zaal"
}

func (s *streamer) describe(what, category string) string {
	if category != "" {
		what += " Category: " + category + "."
	}
	if s.mature {
		what += " " + s.name + " marked this channel as for adults."
	}
	return what
}

// picture gives a card its picture. A mature channel keeps the branded one: the watch page shows
// its title and category before the warning, but no picture of the stream.
func (s *streamer) picture(c *card, path, alt string) {
	if path == "" || s.mature {
		c.small = false
		return
	}
	c.image, c.alt = path, alt
}

// live returns the live channel of a broadcast, or nil if it is offline or that is not known soon.
func (h *Handler) live(ctx context.Context, broadcast string) *directory.Channel {
	found := make(chan *directory.Channel, 1)
	go func() {
		channels, _ := h.cfg.Live(ctx)
		for i := range channels {
			if channels[i].Broadcast == broadcast {
				found <- &channels[i]
				return
			}
		}
		found <- nil
	}()
	select {
	case c := <-found:
		return c
	case <-time.After(liveWait):
	case <-ctx.Done():
	}
	return nil
}

// tags writes a card as the page's head tags, in place of the ones it was built with.
func (h *Handler) tags(c *card) string {
	image, alt, size := c.image, c.alt, "summary_large_image"
	if image == "" {
		image, alt = "/assets/og.png", "Zaal"
	}
	if c.small {
		size = "summary"
	}
	address := h.cfg.PublicURL + c.path
	title, description := tidy(c.title), shorten(tidy(c.description), maxDescription)
	var b strings.Builder
	fmt.Fprintf(&b, "<title>%s</title>\n", html.EscapeString(title))
	fmt.Fprintf(&b, "    <link rel=\"canonical\" href=\"%s\" />\n", html.EscapeString(address))
	for _, tag := range [][3]string{
		{"name", "description", description},
		{"property", "og:type", "website"},
		{"property", "og:site_name", "Zaal"},
		{"property", "og:title", title},
		{"property", "og:description", description},
		{"property", "og:url", address},
		{"property", "og:image", h.cfg.PublicURL + image},
		{"property", "og:image:alt", tidy(alt)},
		{"name", "twitter:card", size},
	} {
		fmt.Fprintf(&b, "    <meta %s=\"%s\" content=\"%s\" />\n", tag[0], tag[1], html.EscapeString(tag[2]))
	}
	return strings.TrimSpace(b.String())
}

// tidy puts text on one line.
func tidy(text string) string { return strings.Join(strings.Fields(text), " ") }

func shorten(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return strings.TrimSpace(string(runes[:limit-1])) + "…"
}
