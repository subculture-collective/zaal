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

// Store is the bucket the avatars and banners are kept in, the emotes' bucket; *s3.Store is one.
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
		return avatarPicture.url(channel, file)
	}
	return pasted
}

// picture is one of the two images a channel uploads. Both are stored, replaced, removed and
// served the same way.
type picture struct {
	// noun names it in messages, and the lock its changes take turns under.
	noun string
	// column is where channel_info names the file; clear is what else a change empties.
	column, clear string
	// prefix starts its keys in the bucket, and route its address on Zaal.
	prefix, route string
	maxStored     int64
	make          func([]byte) (avatarImage, error)
}

var (
	avatarPicture = picture{"avatar", "avatar_file", ", avatar_url = ''", AvatarPrefix, "/api/avatars/", MaxAvatarBytes, makeAvatar}
	bannerPicture = picture{"banner", "banner_file", "", BannerPrefix, "/api/banners/", maxStoredBannerBytes, makeBanner}
)

func (p picture) url(channel, file string) string { return p.route + channel + "/" + file }

func (p picture) key(channel, file string) string { return p.prefix + channel + "/" + file }

func (h *Handler) putAvatar(w http.ResponseWriter, r *http.Request) {
	h.putPicture(w, r, avatarPicture)
}

func (h *Handler) putBanner(w http.ResponseWriter, r *http.Request) {
	h.putPicture(w, r, bannerPicture)
}

func (h *Handler) deleteAvatar(w http.ResponseWriter, r *http.Request) {
	h.deletePicture(w, r, avatarPicture)
}

func (h *Handler) deleteBanner(w http.ResponseWriter, r *http.Request) {
	h.deletePicture(w, r, bannerPicture)
}

func (h *Handler) avatar(w http.ResponseWriter, r *http.Request) { h.servePicture(w, r, avatarPicture) }

func (h *Handler) banner(w http.ResponseWriter, r *http.Request) { h.servePicture(w, r, bannerPicture) }

// putPicture makes a picture from the request's body, which is the image file itself.
func (h *Handler) putPicture(w http.ResponseWriter, r *http.Request, p picture) {
	u, id, err := h.editor(w, r, h.avatarLimit)
	if err != nil {
		h.fail(w, err)
		return
	}
	if h.store == nil {
		h.fail(w, &httpError{http.StatusServiceUnavailable, p.noun + "s are not configured"})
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
	img, err := p.make(data)
	if err != nil {
		h.fail(w, err)
		return
	}
	channel := r.PathValue("channel")
	if err := h.setPicture(r.Context(), p, id, channel, img); err != nil {
		h.fail(w, err)
		return
	}
	log.Printf("channel: user %s uploaded the %s of channel %s", u.ID, p.noun, channel)
	writeJSON(w, http.StatusOK, map[string]string{p.noun + "_url": p.url(channel, img.file)})
}

// setPicture stores the image and makes it the channel's, in place of an uploaded one (and, for
// an avatar, of a pasted URL), then deletes the old object. Changes to one channel's picture take
// turns, so the old file named under the lock is the one replaced.
func (h *Handler) setPicture(ctx context.Context, p picture, id, channel string, img avatarImage) error {
	tx, err := h.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($2 || ':' || $1, 0))", id, p.noun); err != nil {
		return err
	}
	var old string
	if err := tx.QueryRow(ctx, "SELECT "+p.column+" FROM channel_info WHERE user_id = $1", id).Scan(&old); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	key := p.key(channel, img.file)
	if err := h.store.Put(ctx, key, img.data, img.contentType); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, "INSERT INTO channel_info (user_id, "+p.column+") VALUES ($1, $2) "+
		"ON CONFLICT (user_id) DO UPDATE SET "+p.column+" = EXCLUDED."+p.column+p.clear+", updated_at = now()",
		id, img.file)
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		// The same image uploaded again has the same name, and is the live picture.
		if img.file != old {
			h.deleteObject(key)
		}
		return err
	}
	if old != "" && old != img.file {
		h.deleteObject(p.key(channel, old))
	}
	return nil
}

// deletePicture removes the channel's avatar (uploaded or pasted) or banner. A channel without one
// answers 204 too.
func (h *Handler) deletePicture(w http.ResponseWriter, r *http.Request, p picture) {
	u, id, err := h.editor(w, r, h.avatarLimit)
	if err != nil {
		h.fail(w, err)
		return
	}
	channel := r.PathValue("channel")
	old, err := h.clearPicture(r.Context(), p, id)
	if err != nil {
		h.fail(w, err)
		return
	}
	if old != "" && h.store != nil {
		h.deleteObject(p.key(channel, old))
	}
	log.Printf("channel: user %s removed the %s of channel %s", u.ID, p.noun, channel)
	w.WriteHeader(http.StatusNoContent)
}

// clearPicture empties the picture's columns and returns the uploaded file the channel had, if any.
func (h *Handler) clearPicture(ctx context.Context, p picture, id string) (string, error) {
	tx, err := h.db.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($2 || ':' || $1, 0))", id, p.noun); err != nil {
		return "", err
	}
	var old string
	err = tx.QueryRow(ctx, "SELECT "+p.column+" FROM channel_info WHERE user_id = $1", id).Scan(&old)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err == nil {
		_, err = tx.Exec(ctx, "UPDATE channel_info SET "+p.column+" = ''"+p.clear+", updated_at = now() WHERE user_id = $1", id)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	return old, err
}

// deleteObject removes an image the channel no longer uses. A failure leaves the object
// unreachable, since pictures are served only while the channel names them, so it is logged and
// not reported.
func (h *Handler) deleteObject(key string) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := h.store.Delete(ctx, key); err != nil {
		log.Printf("channel: %v", err)
	}
}

// servePicture serves an uploaded picture while the channel names it.
func (h *Handler) servePicture(w http.ResponseWriter, r *http.Request, p picture) {
	channel, file := r.PathValue("channel"), r.PathValue("file")
	if !channelname.Valid(channel) || !avatarFilePattern.MatchString(file) {
		h.fail(w, errNoPicture)
		return
	}
	if h.store == nil {
		h.fail(w, &httpError{http.StatusServiceUnavailable, p.noun + "s are not configured"})
		return
	}
	var found bool
	err := h.db.QueryRow(r.Context(),
		"SELECT EXISTS (SELECT 1 FROM channel_info c JOIN users u ON u.id = c.user_id WHERE lower(u.name) = $1 AND c."+p.column+" = $2)",
		channel, file).Scan(&found)
	if err != nil {
		h.fail(w, err)
		return
	}
	if !found {
		h.fail(w, errNoPicture)
		return
	}
	resp, err := h.store.Get(r.Context(), p.key(channel, file), nil)
	if errors.Is(err, s3.ErrNotFound) {
		h.fail(w, errNoPicture)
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
	_, _ = io.Copy(w, io.LimitReader(resp.Body, p.maxStored))
}

var errNoPicture = &httpError{http.StatusNotFound, "no such picture"}
