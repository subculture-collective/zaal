package channel

import (
	"context"
	"errors"
	"io"
	"log"
	"net/http"
	"regexp"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/internal/channelname"
	"github.com/subculture-collective/zaal/control/internal/s3"
)

// AvatarPrefix starts every avatar's key in the bucket.
const AvatarPrefix = "avatars/"

// avatarCache is how long browsers and proxies keep an avatar. A changed avatar gets a new file
// name, so a stored one never changes.
const avatarCache = "public, max-age=31536000, immutable"

var avatarFilePattern = regexp.MustCompile(`^[0-9a-f]{16}\.(jpg|png)$`)

// Store is the bucket the avatars are kept in, the emotes' bucket; *s3.Store is one.
type Store interface {
	Get(ctx context.Context, key string, header http.Header) (*http.Response, error)
	Put(ctx context.Context, key string, body []byte, contentType string) error
	Delete(ctx context.Context, key string) error
}

// AvatarURL is the avatar a channel shows: the uploaded file's address when it has one, else the
// URL the streamer pasted before uploads existed, else empty. Every reply that carries a
// channel's avatar_url uses it. The channel is its name in lower case, as in the address.
func AvatarURL(channel, file, pasted string) string {
	if file != "" {
		return avatarPath(channel, file)
	}
	return pasted
}

// avatarPath is where an uploaded avatar is served from, on Zaal's own address.
func avatarPath(channel, file string) string { return "/api/avatars/" + channel + "/" + file }

func avatarKey(channel, file string) string { return AvatarPrefix + channel + "/" + file }

// putAvatar makes the avatar from the request's body, which is the image file itself.
func (h *Handler) putAvatar(w http.ResponseWriter, r *http.Request) {
	u, id, err := h.editor(w, r, h.avatarLimit)
	if err != nil {
		h.fail(w, err)
		return
	}
	if h.store == nil {
		h.fail(w, &httpError{http.StatusServiceUnavailable, "avatars are not configured"})
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxAvatarBytes))
	if err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			h.fail(w, tooLarge())
		} else {
			h.fail(w, badRequest("image: the upload was cut off; try again"))
		}
		return
	}
	// A few at a time: a decoded image can take 64 MB.
	select {
	case h.decoding <- struct{}{}:
		defer func() { <-h.decoding }()
	case <-r.Context().Done():
		return
	}
	img, err := makeAvatar(data)
	if err != nil {
		h.fail(w, err)
		return
	}
	channel := r.PathValue("channel")
	if err := h.setAvatar(r.Context(), id, channel, img); err != nil {
		h.fail(w, err)
		return
	}
	log.Printf("channel: user %s uploaded the avatar of channel %s", u.ID, channel)
	writeJSON(w, http.StatusOK, map[string]string{"avatar_url": avatarPath(channel, img.file)})
}

// setAvatar stores the image and makes it the channel's avatar, in place of an uploaded one and
// of a pasted URL, then deletes the old object. Changes to one channel's avatar take turns, so
// the old file named under the lock is the one replaced.
func (h *Handler) setAvatar(ctx context.Context, id, channel string, img avatarImage) error {
	tx, err := h.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('avatar:' || $1, 0))", id); err != nil {
		return err
	}
	var old string
	if err := tx.QueryRow(ctx, "SELECT avatar_file FROM channel_info WHERE user_id = $1", id).Scan(&old); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	key := avatarKey(channel, img.file)
	if err := h.store.Put(ctx, key, img.data, img.contentType); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO channel_info (user_id, avatar_file) VALUES ($1, $2)
		ON CONFLICT (user_id) DO UPDATE SET avatar_file = EXCLUDED.avatar_file, avatar_url = '', updated_at = now()`,
		id, img.file)
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		// The same image uploaded again has the same name, and is the live avatar.
		if img.file != old {
			h.deleteObject(key)
		}
		return err
	}
	if old != "" && old != img.file {
		h.deleteObject(avatarKey(channel, old))
	}
	return nil
}

// deleteAvatar removes the channel's avatar, uploaded or pasted. A channel without one answers 204 too.
func (h *Handler) deleteAvatar(w http.ResponseWriter, r *http.Request) {
	u, id, err := h.editor(w, r, h.avatarLimit)
	if err != nil {
		h.fail(w, err)
		return
	}
	channel := r.PathValue("channel")
	old, err := h.clearAvatar(r.Context(), id)
	if err != nil {
		h.fail(w, err)
		return
	}
	if old != "" && h.store != nil {
		h.deleteObject(avatarKey(channel, old))
	}
	log.Printf("channel: user %s removed the avatar of channel %s", u.ID, channel)
	w.WriteHeader(http.StatusNoContent)
}

// clearAvatar empties both avatar columns and returns the uploaded file the channel had, if any.
func (h *Handler) clearAvatar(ctx context.Context, id string) (string, error) {
	tx, err := h.db.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended('avatar:' || $1, 0))", id); err != nil {
		return "", err
	}
	var old string
	err = tx.QueryRow(ctx, "SELECT avatar_file FROM channel_info WHERE user_id = $1", id).Scan(&old)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err == nil {
		_, err = tx.Exec(ctx, "UPDATE channel_info SET avatar_file = '', avatar_url = '', updated_at = now() WHERE user_id = $1", id)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	return old, err
}

// deleteObject removes an image that is no longer the avatar. A failure leaves the object
// unreachable, since avatars are served only while the channel names them, so it is logged and
// not reported.
func (h *Handler) deleteObject(key string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := h.store.Delete(ctx, key); err != nil {
		log.Printf("channel: %v", err)
	}
}

// avatar serves an uploaded avatar while the channel has it as its avatar.
func (h *Handler) avatar(w http.ResponseWriter, r *http.Request) {
	channel, file := r.PathValue("channel"), r.PathValue("file")
	if !channelname.Valid(channel) || !avatarFilePattern.MatchString(file) {
		h.fail(w, errNoAvatar)
		return
	}
	if h.store == nil {
		h.fail(w, &httpError{http.StatusServiceUnavailable, "avatars are not configured"})
		return
	}
	var found bool
	err := h.db.QueryRow(r.Context(),
		"SELECT EXISTS (SELECT 1 FROM channel_info c JOIN users u ON u.id = c.user_id WHERE lower(u.name) = $1 AND c.avatar_file = $2)",
		channel, file).Scan(&found)
	if err != nil {
		h.fail(w, err)
		return
	}
	if !found {
		h.fail(w, errNoAvatar)
		return
	}
	resp, err := h.store.Get(r.Context(), avatarKey(channel, file), nil)
	if errors.Is(err, s3.ErrNotFound) {
		h.fail(w, errNoAvatar)
		return
	}
	if err != nil {
		h.fail(w, err)
		return
	}
	defer resp.Body.Close()
	header := w.Header()
	// From the extension, which only this package writes; never the bucket's say.
	header.Set("Content-Type", avatarTypes[file[len(file)-3:]])
	header.Set("Cache-Control", avatarCache)
	header.Set("X-Content-Type-Options", "nosniff")
	// Opened on its own, the image can run nothing.
	header.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	if resp.ContentLength >= 0 {
		header.Set("Content-Length", strconv.FormatInt(resp.ContentLength, 10))
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, io.LimitReader(resp.Body, MaxAvatarBytes))
}

var errNoAvatar = &httpError{http.StatusNotFound, "no such avatar"}
