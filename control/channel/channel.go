// Package channel keeps what a streamer says about their stream and channel:
// the stream's title, category, tags, language and mature flag, and the
// channel's avatar, banner, accent colour, about text, links and panels. The watch page shows them and
// the directory lists the stream's part. See control/README.md.
package channel

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"math"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/pressly/goose/v3/database"
	"github.com/pressly/goose/v3/lock"
	"github.com/subculture-collective/zaal/control/internal/response"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/chat"
	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/ratelimit"

	"github.com/subculture-collective/zaal/control/internal/events"
)

// Limits on what a streamer may save.
const (
	MaxTitle    = 140
	MaxCategory = 50
	MaxTags     = 10
	MaxTag      = 25
	MaxAbout    = 1000
	MaxRules    = 500
	MaxLinks    = 5
	MaxLabel    = 40
	MaxPanels   = 10
	MaxPanelTxt = 1000
	MaxURL      = 500
	maxBody     = 64 << 10
)

var (
	// Letters and digits, as Twitch's tags; no spaces.
	tagPattern = regexp.MustCompile(`^[\p{L}\p{N}]+$`)
	// An ISO 639-1 or 639-3 code.
	languagePattern = regexp.MustCompile(`^[a-z]{2,3}$`)
	accentPattern   = regexp.MustCompile(`^#[0-9a-f]{6}$`)
)

//go:embed migrations/*.sql
var migrations embed.FS

// Migrate brings the channel table up to date. It has its own version table and
// refers to the account tables, so it runs after auth.Migrate.
func Migrate(ctx context.Context, pool *pgxpool.Pool) error {
	files, err := fs.Sub(migrations, "migrations")
	if err != nil {
		return err
	}
	locker, err := lock.NewPostgresSessionLocker()
	if err != nil {
		return err
	}
	store, err := database.NewStore(database.DialectPostgres, "channel_db_version")
	if err != nil {
		return err
	}
	db := stdlib.OpenDBFromPool(pool)
	defer func() { _ = db.Close() }()
	provider, err := goose.NewProvider("", db, files, goose.WithStore(store), goose.WithSessionLocker(locker))
	if err != nil {
		return err
	}
	if _, err := provider.Up(ctx); err != nil {
		return fmt.Errorf("migrate channel: %w", err)
	}
	return nil
}

// Stream is what the directory lists about a live stream.
type Stream struct {
	Title    string   `json:"title"`
	Category string   `json:"category"`
	Tags     []string `json:"tags"`
	// An ISO 639 language code, or empty.
	Language string `json:"language"`
	// Mature is the streamer's own flag that the stream is for adults.
	Mature bool `json:"mature"`
	// AvatarURL is the uploaded avatar's address on Zaal's own origin, or the URL a streamer
	// pasted before uploads existed, or empty; see AvatarURL. The server sets it: a value sent
	// in a save is ignored, and an avatar is changed with PUT and DELETE on
	// /api/channels/{channel}/avatar. Lists carry it for every channel, live or not.
	AvatarURL string `json:"avatar_url"`
}

// CategorySlug is the key a category goes by: lower case, with each run of spaces or hyphens
// as one hyphen. "Just  Chatting", "just chatting" and "just-chatting" are one category.
// It is empty for no category.
func CategorySlug(category string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.ReplaceAll(category, "-", " ")), "-"))
}

// Link is one of the channel's links.
type Link struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

// Panel is a block of the channel's about section: a title, plain text, an
// image and a link, any of which may be empty.
type Panel struct {
	Title    string `json:"title"`
	Text     string `json:"text"`
	ImageURL string `json:"image_url"`
	LinkURL  string `json:"link_url"`
}

// Info is everything the streamer says about their stream and channel.
type Info struct {
	Stream
	About  string  `json:"about"`
	Links  []Link  `json:"links"`
	Panels []Panel `json:"panels"`
	// Rules is the channel's chat rules, shown to a viewer before their first message.
	Rules string `json:"rules"`
	// RulesVersion counts the saves that changed Rules, so a viewer who agreed to an earlier
	// text is asked again. The server sets it; a value sent in a save is ignored.
	RulesVersion int `json:"rules_version"`
	// Accent is the channel page's highlight colour as #rrggbb, or empty for Zaal's own. Any
	// colour is kept as chosen; the page darkens or lightens it for each theme until it reads
	// (web/src/accent.ts).
	Accent string `json:"accent"`
	// BannerURL is the uploaded banner's address, or empty. Like AvatarURL the server sets it, and
	// a banner is changed with PUT and DELETE on /api/channels/{channel}/banner.
	BannerURL string `json:"banner_url"`
}

// Handler serves the channel info endpoints.
type Handler struct {
	Publish events.Publish
	// Audit records changes to what the directory lists. nil without a chat service, as when
	// developing; then nothing is recorded.
	Audit func(context.Context, chat.Action) error
	// Lookup returns what a channel page draws for a featured playlist, clip or recording, or nil
	// when the channel may not feature it (gone, hidden, private or someone else's). nil turns
	// featuring off.
	Lookup func(ctx context.Context, owner, broadcast, kind, id string) (any, error)
	db     *pgxpool.Pool
	// store is nil when no bucket is configured: uploads and images answer 503.
	store Store
	// user returns the user signed in on the request, or nil.
	user        func(*http.Request) (*auth.User, error)
	limit       *ratelimit.Limiter
	avatarLimit *ratelimit.Limiter
	alertLimit  *ratelimit.Limiter
	// decoding holds a slot for each avatar or banner being decoded.
	decoding chan struct{}
	now      func() time.Time
}

// New serves the channel info kept in db and the avatars kept in store. store may be nil.
func New(db *pgxpool.Pool, store Store, user func(*http.Request) (*auth.User, error)) *Handler {
	return &Handler{
		db:    db,
		store: store,
		user:  user,
		// Ten saves at once, then one every 3 s, per user.
		limit: ratelimit.New(3*time.Second, 10),
		// Ten avatar or banner uploads or removals at once, then one every 6 s, per user, as for emotes.
		avatarLimit: ratelimit.New(6*time.Second, 10),
		// A streamer setting up alerts uploads several files in a row: 20 at once, then one every 3 s.
		alertLimit: ratelimit.New(3*time.Second, 20),
		decoding:   make(chan struct{}, 4),
		now:        time.Now,
	}
}

// Routes adds the endpoints to mux.
func (h *Handler) Routes(mux *http.ServeMux) {
	// Saving changes state, so it refuses requests from other sites, as control/auth does.
	protect := http.NewCrossOriginProtection()
	mux.HandleFunc("GET /api/channels/{channel}/info", h.get)
	mux.HandleFunc("GET /api/channels/{channel}/goals", h.getGoals)
	mux.HandleFunc("GET /api/goals/{owner}", h.getGoals)
	mux.Handle("PUT /api/channels/{channel}/goals", protect.Handler(http.HandlerFunc(h.putGoals)))
	mux.Handle("PUT /api/channels/{channel}/info", protect.Handler(http.HandlerFunc(h.put)))
	mux.Handle("PUT /api/channels/{channel}/avatar", protect.Handler(http.HandlerFunc(h.putAvatar)))
	mux.Handle("DELETE /api/channels/{channel}/avatar", protect.Handler(http.HandlerFunc(h.deleteAvatar)))
	mux.HandleFunc("GET /api/avatars/{channel}/{file}", h.avatar)
	mux.HandleFunc("GET /api/channel/alerts", h.getAlerts)
	mux.Handle("PUT /api/channel/alerts", protect.Handler(http.HandlerFunc(h.putAlerts)))
	mux.Handle("PUT /api/channel/alerts/image", protect.Handler(http.HandlerFunc(h.putAlertImage)))
	mux.Handle("PUT /api/channel/alerts/sound", protect.Handler(http.HandlerFunc(h.putAlertSound)))
	mux.HandleFunc("GET /api/alert-media/{channel}/{file}", h.alertMedia)
	mux.Handle("PUT /api/channels/{channel}/banner", protect.Handler(http.HandlerFunc(h.putBanner)))
	mux.Handle("DELETE /api/channels/{channel}/banner", protect.Handler(http.HandlerFunc(h.deleteBanner)))
	mux.HandleFunc("GET /api/banners/{channel}/{file}", h.banner)
	mux.HandleFunc("GET /api/channels/{channel}/featured", h.getFeatured)
	mux.Handle("PUT /api/channels/{channel}/featured", protect.Handler(http.HandlerFunc(h.putFeatured)))
}

type httpError struct {
	status  int
	message string
}

func (e *httpError) Error() string { return e.message }

func badRequest(format string, args ...any) error {
	return &httpError{http.StatusBadRequest, fmt.Sprintf(format, args...)}
}

func (h *Handler) fail(w http.ResponseWriter, err error) {
	if e, ok := errors.AsType[*httpError](err); ok {
		writeJSON(w, e.status, map[string]string{"error": e.message})
		return
	}
	log.Printf("channel: %v", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "something went wrong; try again"})
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Cache-Control", "no-cache")
	_ = response.WriteJSON(w, status, body)
}

var errNoChannel = &httpError{http.StatusNotFound, "no such channel"}

// channel returns the ID of the account whose channel is name: a streamer or
// admin whose display name is name in lower case.
func (h *Handler) channel(ctx context.Context, name string) (string, error) {
	if !channelname.Valid(name) {
		return "", errNoChannel
	}
	var id string
	err := h.db.QueryRow(ctx,
		"SELECT id FROM users WHERE lower(name) = $1 AND role IN ('streamer', 'admin')", name).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errNoChannel
	}
	return id, err
}

const infoColumns = "title, category, tags, language, mature, avatar_url, avatar_file, about, links, panels, rules, rules_version, accent, banner_file"

func scanInfo(row pgx.Row, channel string) (Info, error) {
	var info Info
	var pasted, file, banner string
	var links, panels []byte
	err := row.Scan(&info.Title, &info.Category, &info.Tags, &info.Language, &info.Mature,
		&pasted, &file, &info.About, &links, &panels, &info.Rules, &info.RulesVersion, &info.Accent, &banner)
	info.AvatarURL = AvatarURL(channel, file, pasted)
	info.BannerURL = bannerURL(channel, banner)
	if err == nil {
		err = json.Unmarshal(links, &info.Links)
	}
	if err == nil {
		err = json.Unmarshal(panels, &info.Panels)
	}
	return info.filled(), err
}

// filled gives the lists of an empty Info empty values, so they encode as [].
func (info Info) filled() Info {
	if info.Tags == nil {
		info.Tags = []string{}
	}
	if info.Links == nil {
		info.Links = []Link{}
	}
	if info.Panels == nil {
		info.Panels = []Panel{}
	}
	return info
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	channel := r.PathValue("channel")
	id, err := h.channel(r.Context(), channel)
	if err != nil {
		h.fail(w, err)
		return
	}
	info, err := scanInfo(h.db.QueryRow(r.Context(), "SELECT "+infoColumns+" FROM channel_info WHERE user_id = $1", id), channel)
	if errors.Is(err, pgx.ErrNoRows) {
		info, err = Info{}.filled(), nil
	}
	if err != nil {
		h.fail(w, err)
		return
	}
	var followers int64
	if err := h.db.QueryRow(r.Context(), "SELECT count(*) FROM follows WHERE channel_id = $1", id).Scan(&followers); err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Info
		Followers int64 `json:"followers"`
	}{info, followers})
}

// editor checks that the signed-in user may change the channel: its streamer, or an admin, and
// counts the change against limit. It returns the user and the channel's account ID.
func (h *Handler) editor(w http.ResponseWriter, r *http.Request, limit *ratelimit.Limiter) (*auth.User, string, error) {
	u, err := h.user(r)
	if err != nil {
		return nil, "", err
	}
	if u == nil {
		return nil, "", &httpError{http.StatusUnauthorized, "sign in first"}
	}
	id, err := h.channel(r.Context(), r.PathValue("channel"))
	if err != nil {
		return nil, "", err
	}
	if u.ID != id && u.Role != auth.Admin {
		return nil, "", &httpError{http.StatusForbidden, "only the channel's streamer or an admin may change it"}
	}
	if ok, wait := limit.Allow(u.ID, h.now()); !ok {
		seconds := int(math.Ceil(wait.Seconds()))
		w.Header().Set("Retry-After", fmt.Sprint(seconds))
		return nil, "", &httpError{http.StatusTooManyRequests, fmt.Sprintf("too many changes; wait %d s", seconds)}
	}
	return u, id, nil
}

func (h *Handler) put(w http.ResponseWriter, r *http.Request) {
	u, id, err := h.editor(w, r, h.limit)
	if err != nil {
		h.fail(w, err)
		return
	}
	channel := r.PathValue("channel")
	if mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType != "application/json" {
		h.fail(w, &httpError{http.StatusUnsupportedMediaType, "send application/json"})
		return
	}
	var info Info
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&info); err != nil {
		h.fail(w, badRequest("invalid JSON body"))
		return
	}
	info, err = Check(info)
	if err != nil {
		h.fail(w, err)
		return
	}
	links, _ := json.Marshal(info.Links)
	panels, _ := json.Marshal(info.Panels)
	// The rules' version goes up when the text changes: a new row starts at 1 for text, and an
	// update compares with the saved text (every SET expression reads the old row). The avatar
	// and banner are not in the save: they have their own routes, and the answer carries the ones
	// the channel has.
	var pasted, avatarFile, bannerFile string
	ctx := r.Context()
	tx, err := h.db.Begin(ctx)
	if err != nil {
		h.fail(w, err)
		return
	}
	defer tx.Rollback(ctx)
	// Serialize edits even before the first channel_info row exists.
	if _, err = tx.Exec(ctx, "SELECT id FROM users WHERE id=$1 FOR UPDATE", id); err != nil {
		h.fail(w, err)
		return
	}
	var old Stream
	err = tx.QueryRow(ctx, "SELECT title, category, tags, mature FROM channel_info WHERE user_id=$1", id).
		Scan(&old.Title, &old.Category, &old.Tags, &old.Mature)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		h.fail(w, err)
		return
	}
	err = tx.QueryRow(ctx, `
  INSERT INTO channel_info (user_id, title, category, tags, language, mature, about,
			links, panels, rules, rules_version, accent, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::text, CASE WHEN $10::text <> '' THEN 1 ELSE 0 END, $11, now())
		ON CONFLICT (user_id) DO UPDATE SET
			title = EXCLUDED.title, category = EXCLUDED.category, tags = EXCLUDED.tags,
			language = EXCLUDED.language, mature = EXCLUDED.mature,
			about = EXCLUDED.about, links = EXCLUDED.links, panels = EXCLUDED.panels,
			rules = EXCLUDED.rules, accent = EXCLUDED.accent,
			rules_version = CASE WHEN channel_info.rules <> EXCLUDED.rules
				THEN channel_info.rules_version + 1 ELSE channel_info.rules_version END,
			updated_at = now()
		RETURNING rules_version, avatar_url, avatar_file, banner_file`,
		id, info.Title, info.Category, info.Tags, info.Language, info.Mature, info.About,
		links, panels, info.Rules, info.Accent).Scan(&info.RulesVersion, &pasted, &avatarFile, &bannerFile)
	if err != nil {
		h.fail(w, err)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		h.fail(w, err)
		return
	}
	// Recorded after the save: a title change during a show must not wait on the chat
	// service. It is one entry, so a save is never half recorded; a failure is only logged.
	if changed := changes(old, info.Stream); h.Audit != nil && len(changed) > 0 {
		auditCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		err := h.Audit(auditCtx, chat.Action{
			Event:       chat.Event{Type: "channel_info", Channel: "chat:" + auth.Broadcast(channel), AtMS: h.now().UnixMilli()},
			ModeratorID: u.ID, Moderator: u.Name, Changes: changed,
		})
		cancel()
		if err != nil {
			log.Printf("channel: audit not recorded: %v", err)
		}
	}
	if h.Publish != nil {
		if old.Title != info.Title {
			h.Publish(id, "title", info.Title)
		}
		if old.Category != info.Category {
			h.Publish(id, "category", info.Category)
		}
	}
	info.AvatarURL = AvatarURL(channel, avatarFile, pasted)
	info.BannerURL = bannerURL(channel, bannerFile)
	log.Printf("channel: user %s changed the info of channel %s", u.ID, channel)
	writeJSON(w, http.StatusOK, info)
}

// changes lists what a save changes of the title, category, tags and mature flag.
func changes(old, saved Stream) []chat.Change {
	var out []chat.Change
	add := func(field, from, to string) {
		if from != to {
			out = append(out, chat.Change{Field: field, Old: from, New: to})
		}
	}
	add("title", old.Title, saved.Title)
	add("category", old.Category, saved.Category)
	add("tags", strings.Join(old.Tags, ", "), strings.Join(saved.Tags, ", "))
	add("mature", strconv.FormatBool(old.Mature), strconv.FormatBool(saved.Mature))
	return out
}

// Check returns info tidied (spaces trimmed, tags without repeats, empty links
// and panels dropped, and the server's own fields emptied), or a 400 error naming the first
// field that breaks a rule.
func Check(info Info) (Info, error) {
	var err error
	check := func(field string, value *string, limit int, multiline bool) {
		if err == nil {
			*value, err = text(field, *value, limit, multiline)
		}
	}
	check("title", &info.Title, MaxTitle, false)
	check("category", &info.Category, MaxCategory, false)
	check("about", &info.About, MaxAbout, true)
	check("rules", &info.Rules, MaxRules, true)
	if err != nil {
		return Info{}, err
	}
	// The version is the server's, not the sender's, and so are the pictures: an upload sets them.
	info.RulesVersion = 0
	info.AvatarURL = ""
	info.BannerURL = ""
	info.Accent = strings.ToLower(strings.TrimSpace(info.Accent))
	if info.Accent != "" && !accentPattern.MatchString(info.Accent) {
		return Info{}, badRequest("accent: a colour as #rrggbb")
	}
	if info.Language != "" && !languagePattern.MatchString(info.Language) {
		return Info{}, badRequest("language: a two- or three-letter ISO 639 code in lower case")
	}

	tags := []string{}
	seen := map[string]bool{}
	for _, tag := range info.Tags {
		tag = strings.TrimSpace(tag)
		if tag == "" {
			continue
		}
		if utf8.RuneCountInString(tag) > MaxTag || !tagPattern.MatchString(tag) {
			return Info{}, badRequest("tags: each 1 to %d letters or digits, without spaces; %q is not", MaxTag, tag)
		}
		if key := strings.ToLower(tag); !seen[key] {
			seen[key] = true
			tags = append(tags, tag)
		}
	}
	if len(tags) > MaxTags {
		return Info{}, badRequest("tags: at most %d", MaxTags)
	}
	info.Tags = tags

	links := []Link{}
	for _, l := range info.Links {
		check("links: label", &l.Label, MaxLabel, false)
		if err == nil {
			l.URL, err = link("links: url", l.URL, false)
		}
		if err != nil {
			return Info{}, err
		}
		if l.Label == "" && l.URL == "" {
			continue
		}
		if l.URL == "" {
			return Info{}, badRequest("links: %q needs a URL", l.Label)
		}
		if l.Label == "" {
			l.Label = l.URL
		}
		links = append(links, l)
	}
	if len(links) > MaxLinks {
		return Info{}, badRequest("links: at most %d", MaxLinks)
	}
	info.Links = links

	panels := []Panel{}
	for _, p := range info.Panels {
		check("panels: title", &p.Title, MaxLabel, false)
		check("panels: text", &p.Text, MaxPanelTxt, true)
		if err == nil {
			p.ImageURL, err = link("panels: image_url", p.ImageURL, true)
		}
		if err == nil {
			p.LinkURL, err = link("panels: link_url", p.LinkURL, false)
		}
		if err != nil {
			return Info{}, err
		}
		if p.Title == "" && p.Text == "" && p.ImageURL == "" {
			if p.LinkURL != "" {
				return Info{}, badRequest("panels: a panel with a link needs a title, text or an image")
			}
			continue
		}
		panels = append(panels, p)
	}
	if len(panels) > MaxPanels {
		return Info{}, badRequest("panels: at most %d", MaxPanels)
	}
	info.Panels = panels
	return info, nil
}

// text trims value and checks its length and characters: no control characters,
// and no line breaks unless multiline.
func text(field, value string, limit int, multiline bool) (string, error) {
	value = strings.TrimSpace(value)
	if !utf8.ValidString(value) {
		return "", badRequest("%s: not valid UTF-8", field)
	}
	if n := utf8.RuneCountInString(value); n > limit {
		return "", badRequest("%s: at most %d characters; this has %d", field, limit, n)
	}
	for _, c := range value {
		if unicode.IsControl(c) && !(multiline && (c == '\n' || c == '\r' || c == '\t')) {
			if multiline {
				return "", badRequest("%s: no control characters", field)
			}
			return "", badRequest("%s: one line, without control characters", field)
		}
	}
	return value, nil
}

// link checks an absolute https URL, or for a link that is not an image, http
// too. Images must be https, as the site is, or browsers block them.
func link(field, value string, image bool) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	want := "an https:// or http:// URL"
	if image {
		want = "an https:// URL"
	}
	u, err := url.Parse(value)
	if err != nil || len(value) > MaxURL || u.Host == "" || u.User != nil ||
		!(u.Scheme == "https" || (u.Scheme == "http" && !image)) {
		return "", badRequest("%s: %s of at most %d characters", field, want, MaxURL)
	}
	return value, nil
}

// Streams returns the stream info of each of broadcasts that is a channel with
// info saved, keyed by broadcast (`<channel>.hang`), with its avatar. For the directory.
func Streams(ctx context.Context, db *pgxpool.Pool, broadcasts []string) (map[string]Stream, error) {
	var names []string
	for _, broadcast := range broadcasts {
		if name, ok := strings.CutSuffix(broadcast, ".hang"); ok {
			names = append(names, name)
		}
	}
	streams := map[string]Stream{}
	if len(names) == 0 {
		return streams, nil
	}
	rows, err := db.Query(ctx, `
		SELECT lower(u.name), c.title, c.category, c.tags, c.language, c.mature, c.avatar_url, c.avatar_file
		FROM channel_info c JOIN users u ON u.id = c.user_id
		WHERE lower(u.name) = ANY($1)`, names)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var name, pasted, file string
		var s Stream
		if err := rows.Scan(&name, &s.Title, &s.Category, &s.Tags, &s.Language, &s.Mature, &pasted, &file); err != nil {
			return nil, err
		}
		s.AvatarURL = AvatarURL(name, file, pasted)
		streams[auth.Broadcast(name)] = s
	}
	return streams, rows.Err()
}
