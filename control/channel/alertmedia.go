// Images and sounds for alerts, kept in the emote bucket like avatars. A file's name is a hash
// of its bytes, so a stored one never changes. A streamer uploads a file, names it in their alert
// settings, and saves; a file the saved settings stop naming is deleted.
package channel

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/gif" // registers the GIF decoder for image.DecodeConfig
	"io"
	"log"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/s3"
)

// AlertPrefix starts every alert file's key in the bucket.
const AlertPrefix = "alerts/"

const (
	// MaxAlertImageBytes and MaxAlertSoundBytes are the largest files taken.
	MaxAlertImageBytes = 2 << 20
	MaxAlertSoundBytes = 1 << 20
	// MaxAlertSoundSeconds is the longest sound. An MP3 encoder pads a file by a few hundredths
	// of a second, so soundSlack is allowed on top.
	MaxAlertSoundSeconds = 15
	soundSlack           = 0.25
	maxAlertImageSide    = 4096
	// maxAlertFiles is how many files a channel may keep, in use or not. staleUpload is how long
	// an upload that was never saved is kept.
	maxAlertFiles = 150
	staleUpload   = 24 * time.Hour
)

var (
	alertImagePattern = regexp.MustCompile(`^[0-9a-f]{16}\.(png|gif|webp)$`)
	alertSoundPattern = regexp.MustCompile(`^[0-9a-f]{16}\.(mp3|ogg)$`)
	alertFileTypes    = map[string]string{
		"png": "image/png", "gif": "image/gif", "webp": "image/webp",
		"mp3": "audio/mpeg", "ogg": "audio/ogg",
	}
)

// alertFile is one of the two files an alert may carry.
type alertFile struct {
	noun  string
	limit int
	// check decides from the bytes alone whether data may be used, and gives its extension.
	check func([]byte) (string, error)
}

var (
	alertImage = alertFile{"image", MaxAlertImageBytes, checkAlertImage}
	alertSound = alertFile{"sound", MaxAlertSoundBytes, checkAlertSound}
)

func (f alertFile) tooLarge() error {
	return &httpError{http.StatusRequestEntityTooLarge, fmt.Sprintf("%s: at most %d MB", f.noun, f.limit>>20)}
}

func checkAlertImage(data []byte) (string, error) {
	cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
	// Other packages register decoders in this process, so the name has to be checked.
	if err != nil || (format != "png" && format != "gif" && format != "webp") {
		return "", &httpError{http.StatusUnsupportedMediaType, "image: need a PNG, GIF or WebP image"}
	}
	if cfg.Width < 1 || cfg.Height < 1 || cfg.Width > maxAlertImageSide || cfg.Height > maxAlertImageSide {
		return "", badRequest("image: at most %d by %d pixels; this is %d by %d", maxAlertImageSide, maxAlertImageSide, cfg.Width, cfg.Height)
	}
	return format, nil
}

// alertFileType is the media type of a stored file, from its extension.
func alertFileType(file string) string {
	return alertFileTypes[file[strings.LastIndexByte(file, '.')+1:]]
}

func alertMediaURL(channel, file string) string {
	if file == "" {
		return ""
	}
	return "/api/alert-media/" + channel + "/" + file
}

func (h *Handler) putAlertImage(w http.ResponseWriter, r *http.Request) {
	h.putAlertFile(w, r, alertImage)
}

func (h *Handler) putAlertSound(w http.ResponseWriter, r *http.Request) {
	h.putAlertFile(w, r, alertSound)
}

// putAlertFile stores the request's body, which is the file itself. It changes no alert: the
// reply names the file for the streamer's next save.
func (h *Handler) putAlertFile(w http.ResponseWriter, r *http.Request, f alertFile) {
	u, err := h.signedInStreamer(r)
	if err != nil {
		h.fail(w, err)
		return
	}
	if h.store == nil {
		h.fail(w, &httpError{http.StatusServiceUnavailable, "alert images and sounds are not configured"})
		return
	}
	if ok, wait := h.alertLimit.Allow(u.ID, h.now()); !ok {
		seconds := int(math.Ceil(wait.Seconds()))
		w.Header().Set("Retry-After", strconv.Itoa(seconds))
		h.fail(w, &httpError{http.StatusTooManyRequests, fmt.Sprintf("too many uploads; wait %d s", seconds)})
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, int64(f.limit)))
	if err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			h.fail(w, f.tooLarge())
		} else {
			h.fail(w, badRequest("%s: the upload was cut off; try again", f.noun))
		}
		return
	}
	ext, err := f.check(data)
	if err != nil {
		h.fail(w, err)
		return
	}
	sum := sha256.Sum256(data)
	file := hex.EncodeToString(sum[:8]) + "." + ext
	channel := strings.ToLower(u.Name)
	h.dropStaleUploads(r.Context(), u.ID, channel)
	if err := h.storeAlertFile(r.Context(), u.ID, channel, file, data); err != nil {
		h.fail(w, err)
		return
	}
	log.Printf("channel: user %s uploaded an alert %s to channel %s", u.ID, f.noun, channel)
	writeJSON(w, http.StatusOK, map[string]string{"file": file, "url": alertMediaURL(channel, file)})
}

// lockAlerts makes changes to one channel's alert settings and files take turns.
func lockAlerts(ctx context.Context, tx pgx.Tx, id string) error {
	_, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('alerts:' || $1, 0))", id)
	return err
}

func (h *Handler) storeAlertFile(ctx context.Context, id, channel, file string, data []byte) error {
	tx, err := h.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := lockAlerts(ctx, tx, id); err != nil {
		return err
	}
	var count int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM channel_alert_media WHERE user_id = $1 AND file <> $2", id, file).Scan(&count); err != nil {
		return err
	}
	if count >= maxAlertFiles {
		return &httpError{http.StatusConflict, fmt.Sprintf("a channel keeps at most %d alert files; remove some and save first", maxAlertFiles)}
	}
	if err := h.store.Put(ctx, AlertPrefix+channel+"/"+file, data, alertFileType(file)); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO channel_alert_media (user_id, file) VALUES ($1, $2)
		ON CONFLICT (user_id, file) DO UPDATE SET created_at = now()`, id, file); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// dropStaleUploads removes files uploaded long ago and never saved into an alert.
func (h *Handler) dropStaleUploads(ctx context.Context, id, channel string) {
	rows, err := h.db.Query(ctx, "SELECT file FROM channel_alert_media WHERE user_id = $1 AND created_at < $2",
		id, h.now().Add(-staleUpload))
	var files []string
	if err == nil {
		files, err = pgx.CollectRows(rows, pgx.RowTo[string])
	}
	if err != nil {
		log.Printf("channel: %v", err)
		return
	}
	h.dropAlertFiles(ctx, id, channel, files)
}

// dropAlertFiles deletes those of files that the saved settings do not name. A failure leaves a
// file behind, which a later upload drops, so it is logged and not reported.
func (h *Handler) dropAlertFiles(ctx context.Context, id, channel string, files []string) {
	if len(files) == 0 || h.store == nil {
		return
	}
	// The save that called this is done, whether or not its sender still waits.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	err := pgx.BeginFunc(ctx, h.db, func(tx pgx.Tx) error {
		if err := lockAlerts(ctx, tx, id); err != nil {
			return err
		}
		var saved []byte
		if err := tx.QueryRow(ctx, "SELECT settings FROM channel_alerts WHERE user_id = $1", id).Scan(&saved); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		alerts, err := storedAlerts(saved)
		if err != nil {
			return err
		}
		used := alertFilesIn(alerts)
		for _, file := range files {
			if slices.Contains(used, file) {
				continue
			}
			tag, err := tx.Exec(ctx, "DELETE FROM channel_alert_media WHERE user_id = $1 AND file = $2", id, file)
			if err != nil {
				return err
			}
			if tag.RowsAffected() > 0 {
				if err := h.store.Delete(ctx, AlertPrefix+channel+"/"+file); err != nil {
					log.Printf("channel: %v", err)
				}
			}
		}
		return nil
	})
	if err != nil {
		log.Printf("channel: drop alert files: %v", err)
	}
}

// storedAlerts reads saved settings over the defaults, so a type or a field added since the save
// has its default.
func storedAlerts(saved []byte) (map[string]alertSetting, error) {
	alerts := defaultAlerts()
	if saved == nil {
		return alerts, nil
	}
	var stored map[string]json.RawMessage
	if err := json.Unmarshal(saved, &stored); err != nil {
		return nil, err
	}
	for kind, s := range alerts {
		if raw, ok := stored[kind]; ok {
			if err := json.Unmarshal(raw, &s); err != nil {
				return nil, err
			}
			alerts[kind] = s
		}
	}
	return alerts, nil
}

// alertFilesIn lists the files the settings name.
func alertFilesIn(alerts map[string]alertSetting) []string {
	var files []string
	add := func(l alertLook) {
		for _, file := range []string{l.Image, l.Sound} {
			if file != "" {
				files = append(files, file)
			}
		}
	}
	for _, s := range alerts {
		add(s.alertLook)
		for _, v := range s.Variants {
			add(v.alertLook)
		}
	}
	return files
}

// alertMedia serves an uploaded file while its channel keeps it. The alerts source cannot send
// its credential with an <img> or <audio>, so the files are public, as emotes are.
func (h *Handler) alertMedia(w http.ResponseWriter, r *http.Request) {
	channel, file := r.PathValue("channel"), r.PathValue("file")
	if !channelname.Valid(channel) || !(alertImagePattern.MatchString(file) || alertSoundPattern.MatchString(file)) {
		h.fail(w, errNoAlertFile)
		return
	}
	if h.store == nil {
		h.fail(w, &httpError{http.StatusServiceUnavailable, "alert images and sounds are not configured"})
		return
	}
	var found bool
	err := h.db.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM channel_alert_media m JOIN users u ON u.id = m.user_id
		WHERE lower(u.name) = $1 AND m.file = $2)`, channel, file).Scan(&found)
	if err != nil {
		h.fail(w, err)
		return
	}
	if !found {
		h.fail(w, errNoAlertFile)
		return
	}
	resp, err := h.store.Get(r.Context(), AlertPrefix+channel+"/"+file, nil)
	if errors.Is(err, s3.ErrNotFound) {
		h.fail(w, errNoAlertFile)
		return
	}
	if err != nil {
		h.fail(w, err)
		return
	}
	defer resp.Body.Close()
	// Small enough to hold, which lets a browser ask for part of a sound.
	data, err := io.ReadAll(io.LimitReader(resp.Body, MaxAlertImageBytes))
	if err != nil {
		h.fail(w, err)
		return
	}
	header := w.Header()
	// From the extension, which only this package writes; never the bucket's say.
	header.Set("Content-Type", alertFileType(file))
	header.Set("Cache-Control", avatarCache)
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
}

var errNoAlertFile = &httpError{http.StatusNotFound, "no such file"}
