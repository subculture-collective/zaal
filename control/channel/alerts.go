package channel

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"mime"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
)

// Limits on one alert setting.
const (
	maxAlertSeconds = 99
	maxAlertMessage = 160
)

// alertSetting is how the alerts source shows one type of event.
type alertSetting struct {
	Enabled bool `json:"enabled"`
	Seconds int  `json:"seconds"`
	// Message is the alert's text, with {name} and {amount}. Empty means the
	// source's own wording, which web/src/alert-settings.ts holds.
	Message string `json:"message"`
	// Image and Sound name files uploaded for alerts (alertmedia.go), or are empty. Volume is the
	// sound's, 0 to 100. The URLs are the server's, for reading; a save ignores them.
	Image    string `json:"image"`
	Sound    string `json:"sound"`
	Volume   int    `json:"volume"`
	ImageURL string `json:"image_url,omitempty"`
	SoundURL string `json:"sound_url,omitempty"`
}

// defaultAlerts is what a channel that never saved gets: what alerts.html did
// before it had settings, and the two types it did not show switched off.
func defaultAlerts() map[string]alertSetting {
	on := alertSetting{Enabled: true, Seconds: 6, Volume: 100}
	off := alertSetting{Seconds: 6, Volume: 100}
	return map[string]alertSetting{
		"follow": on, "raid": on, "redemption": on, "clip": on,
		"poll": off, "goal": off,
	}
}

type alertBody struct {
	Alerts map[string]alertSetting `json:"alerts"`
}

// readAlerts answers with owner's settings, every type present.
func (h *Handler) readAlerts(ctx context.Context, w http.ResponseWriter, owner string) {
	var saved []byte
	var channel string
	err := h.db.QueryRow(ctx, `SELECT lower(u.name), a.settings FROM users u LEFT JOIN channel_alerts a ON a.user_id = u.id
		WHERE u.id = $1 AND u.role IN ('streamer', 'admin')`, owner).Scan(&channel, &saved)
	if errors.Is(err, pgx.ErrNoRows) {
		h.fail(w, &httpError{http.StatusForbidden, "channel access ended"})
		return
	}
	var alerts map[string]alertSetting
	if err == nil {
		alerts, err = storedAlerts(saved)
	}
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, alertBody{withAlertURLs(channel, alerts)})
}

// withAlertURLs gives each named file its address.
func withAlertURLs(channel string, alerts map[string]alertSetting) map[string]alertSetting {
	for kind, s := range alerts {
		s.ImageURL, s.SoundURL = alertMediaURL(channel, s.Image), alertMediaURL(channel, s.Sound)
		alerts[kind] = s
	}
	return alerts
}

// signedInStreamer is the channel the alert settings routes change: the
// signed-in user's own.
func (h *Handler) signedInStreamer(r *http.Request) (*auth.User, error) {
	u, err := h.user(r)
	switch {
	case err != nil:
		return nil, err
	case u == nil:
		return nil, &httpError{http.StatusUnauthorized, "sign in first"}
	case u.Role != auth.Streamer && u.Role != auth.Admin:
		return nil, &httpError{http.StatusForbidden, "only a streamer has alerts"}
	}
	return u, nil
}

func (h *Handler) getAlerts(w http.ResponseWriter, r *http.Request) {
	u, err := h.signedInStreamer(r)
	if err != nil {
		h.fail(w, err)
		return
	}
	h.readAlerts(r.Context(), w, u.ID)
}

// AlertsSource gives a paired alerts source its owner's settings. It runs
// behind auth.Service.SourceHandler.
func (h *Handler) AlertsSource(w http.ResponseWriter, r *http.Request, owner string) {
	h.readAlerts(r.Context(), w, owner)
}

func (h *Handler) putAlerts(w http.ResponseWriter, r *http.Request) {
	u, err := h.signedInStreamer(r)
	if err != nil {
		h.fail(w, err)
		return
	}
	id := u.ID
	if ok, wait := h.limit.Allow(id, h.now()); !ok {
		seconds := int(math.Ceil(wait.Seconds()))
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		h.fail(w, &httpError{http.StatusTooManyRequests, "too many changes; try again shortly"})
		return
	}
	if media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); media != "application/json" {
		h.fail(w, &httpError{http.StatusUnsupportedMediaType, "send application/json"})
		return
	}
	var in struct {
		Alerts map[string]json.RawMessage `json:"alerts"`
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&in) != nil {
		h.fail(w, badRequest("invalid JSON body"))
		return
	}
	alerts, err := checkAlerts(in.Alerts)
	if err != nil {
		h.fail(w, err)
		return
	}
	channel := strings.ToLower(u.Name)
	dropped, err := h.saveAlerts(r.Context(), id, alerts)
	if err != nil {
		h.fail(w, err)
		return
	}
	h.dropAlertFiles(r.Context(), id, channel, dropped)
	if h.Publish != nil {
		h.Publish(id, "alerts.changed", "")
	}
	writeJSON(w, http.StatusOK, alertBody{withAlertURLs(channel, alerts)})
}

// saveAlerts keeps the settings, which may name only the channel's own files, and returns the
// files the earlier settings named that these do not.
func (h *Handler) saveAlerts(ctx context.Context, id string, alerts map[string]alertSetting) ([]string, error) {
	var dropped []string
	err := pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		if err := lockAlerts(ctx, tx, id); err != nil {
			return err
		}
		used := alertFilesIn(alerts)
		var missing bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM unnest($2::text[]) f
			WHERE f NOT IN (SELECT file FROM channel_alert_media WHERE user_id = $1))`, id, used).Scan(&missing); err != nil {
			return err
		}
		if missing {
			return badRequest("an image or sound is no longer stored; upload it again")
		}
		var saved []byte
		if err := tx.QueryRow(ctx, "SELECT settings FROM channel_alerts WHERE user_id = $1", id).Scan(&saved); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		old, err := storedAlerts(saved)
		if err != nil {
			return err
		}
		for _, file := range alertFilesIn(old) {
			if !slices.Contains(used, file) {
				dropped = append(dropped, file)
			}
		}
		_, err = tx.Exec(ctx, `INSERT INTO channel_alerts (user_id, settings) VALUES ($1, $2)
			ON CONFLICT (user_id) DO UPDATE SET settings = excluded.settings`, id, alerts)
		return err
	})
	return dropped, err
}

// checkAlerts wants every type and nothing else, and trims the messages. A field left out has
// its default.
func checkAlerts(in map[string]json.RawMessage) (map[string]alertSetting, error) {
	want := defaultAlerts()
	if len(in) != len(want) {
		return nil, badRequest("send settings for every alert type")
	}
	for kind, s := range want {
		raw, ok := in[kind]
		if !ok {
			return nil, badRequest("send settings for every alert type")
		}
		if json.Unmarshal(raw, &s) != nil {
			return nil, badRequest("invalid JSON body")
		}
		if err := checkAlert(&s); err != nil {
			return nil, err
		}
		want[kind] = s
	}
	return want, nil
}

// checkAlert checks one alert and tidies it for saving.
func checkAlert(s *alertSetting) error {
	if s.Seconds < 1 || s.Seconds > maxAlertSeconds {
		return badRequest("seconds must be 1 to %d", maxAlertSeconds)
	}
	s.Message = strings.TrimSpace(s.Message)
	if utf8.RuneCountInString(s.Message) > maxAlertMessage || strings.ContainsFunc(s.Message, unicode.IsControl) {
		return badRequest("a message is one line of up to %d characters", maxAlertMessage)
	}
	if s.Image != "" && !alertImagePattern.MatchString(s.Image) || s.Sound != "" && !alertSoundPattern.MatchString(s.Sound) {
		return badRequest("image and sound must name uploaded files")
	}
	if s.Volume < 0 || s.Volume > 100 {
		return badRequest("volume must be 0 to 100")
	}
	s.ImageURL, s.SoundURL = "", ""
	return nil
}
