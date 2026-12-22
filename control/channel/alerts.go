package channel

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"mime"
	"net/http"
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
}

// defaultAlerts is what a channel that never saved gets: what alerts.html did
// before it had settings, and the two types it did not show switched off.
func defaultAlerts() map[string]alertSetting {
	on := alertSetting{Enabled: true, Seconds: 6}
	off := alertSetting{Seconds: 6}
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
	err := h.db.QueryRow(ctx, `SELECT a.settings FROM users u LEFT JOIN channel_alerts a ON a.user_id = u.id
		WHERE u.id = $1 AND u.role IN ('streamer', 'admin')`, owner).Scan(&saved)
	if errors.Is(err, pgx.ErrNoRows) {
		h.fail(w, &httpError{http.StatusForbidden, "channel access ended"})
		return
	}
	alerts := defaultAlerts()
	if err == nil && saved != nil {
		var stored map[string]alertSetting
		err = json.Unmarshal(saved, &stored)
		for kind := range alerts {
			if s, ok := stored[kind]; ok {
				alerts[kind] = s
			}
		}
	}
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, alertBody{alerts})
}

// signedInStreamer is the channel the alert settings routes change: the
// signed-in user's own.
func (h *Handler) signedInStreamer(r *http.Request) (string, error) {
	u, err := h.user(r)
	switch {
	case err != nil:
		return "", err
	case u == nil:
		return "", &httpError{http.StatusUnauthorized, "sign in first"}
	case u.Role != auth.Streamer && u.Role != auth.Admin:
		return "", &httpError{http.StatusForbidden, "only a streamer has alerts"}
	}
	return u.ID, nil
}

func (h *Handler) getAlerts(w http.ResponseWriter, r *http.Request) {
	id, err := h.signedInStreamer(r)
	if err != nil {
		h.fail(w, err)
		return
	}
	h.readAlerts(r.Context(), w, id)
}

// AlertsSource gives a paired alerts source its owner's settings. It runs
// behind auth.Service.SourceHandler.
func (h *Handler) AlertsSource(w http.ResponseWriter, r *http.Request, owner string) {
	h.readAlerts(r.Context(), w, owner)
}

func (h *Handler) putAlerts(w http.ResponseWriter, r *http.Request) {
	id, err := h.signedInStreamer(r)
	if err != nil {
		h.fail(w, err)
		return
	}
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
	var in alertBody
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&in) != nil {
		h.fail(w, badRequest("invalid JSON body"))
		return
	}
	alerts, err := checkAlerts(in.Alerts)
	if err != nil {
		h.fail(w, err)
		return
	}
	if _, err := h.db.Exec(r.Context(), `INSERT INTO channel_alerts (user_id, settings) VALUES ($1, $2)
		ON CONFLICT (user_id) DO UPDATE SET settings = excluded.settings`, id, alerts); err != nil {
		h.fail(w, err)
		return
	}
	if h.Publish != nil {
		h.Publish(id, "alerts.changed", "")
	}
	writeJSON(w, http.StatusOK, alertBody{alerts})
}

// checkAlerts wants every type and nothing else, and trims the messages.
func checkAlerts(in map[string]alertSetting) (map[string]alertSetting, error) {
	want := defaultAlerts()
	if len(in) != len(want) {
		return nil, badRequest("send settings for every alert type")
	}
	for kind := range want {
		s, ok := in[kind]
		if !ok {
			return nil, badRequest("send settings for every alert type")
		}
		if s.Seconds < 1 || s.Seconds > maxAlertSeconds {
			return nil, badRequest("seconds must be 1 to %d", maxAlertSeconds)
		}
		s.Message = strings.TrimSpace(s.Message)
		if utf8.RuneCountInString(s.Message) > maxAlertMessage || strings.ContainsFunc(s.Message, unicode.IsControl) {
			return nil, badRequest("a message is one line of up to %d characters", maxAlertMessage)
		}
		want[kind] = s
	}
	return want, nil
}
