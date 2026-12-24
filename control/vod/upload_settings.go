package vod

// What a streamer decides about YouTube (#897): which channel, whether recordings go there by
// themselves, and who may see them there. upload.go sends them.

import (
	"cmp"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
)

const (
	// linkCookie ties Google's answer to the browser that asked, so that nobody can link their
	// own channel to someone else's account.
	linkCookie = "__Host-youtube-state"
	linkTime   = 10 * time.Minute
)

var videoPrivacy = []string{"private", "unlisted", "public"}

// WithYouTube lets streamers link a YouTube channel, through the OAuth client that the operator
// made in Google's console. key seals what Google gives, and publicURL is this site.
func (h *Handler) WithYouTube(clientID, clientSecret, publicURL string, key []byte) error {
	client, err := newYouTube(clientID, clientSecret, publicURL, key)
	if err == nil {
		h.youtube = client
	}
	return err
}

func (h *Handler) uploadRoutes(mux *http.ServeMux) {
	guard := http.NewCrossOriginProtection()
	for pattern, handler := range map[string]http.HandlerFunc{
		"GET /api/channel/youtube":                       h.uploadSettings,
		"PATCH /api/channel/youtube":                     h.uploadSettings,
		"DELETE /api/channel/youtube":                    h.uploadSettings,
		"POST /api/channel/youtube/link":                 h.linkYouTube,
		"GET " + linkedPath:                              h.linkedYouTube,
		"POST /api/vods/{broadcast}/{recording}/youtube": h.uploadOne,
	} {
		mux.Handle(pattern, guard.Handler(handler))
	}
}

// channelOwner is the signed-in streamer, where YouTube is configured.
func (h *Handler) channelOwner(r *http.Request) (*auth.User, error) {
	u, err := h.viewer(r)
	switch {
	case err != nil:
		return nil, err
	case u == nil:
		return nil, &httpError{http.StatusUnauthorized, "sign in first"}
	case u.Role != auth.Streamer && u.Role != auth.Admin:
		return nil, &httpError{http.StatusForbidden, "only a streamer has recordings"}
	case h.youtube == nil || h.store == nil || h.stats == nil:
		return nil, errNoYouTube
	}
	return u, nil
}

var (
	errNoYouTube = &httpError{http.StatusServiceUnavailable, "uploads to YouTube are not configured"}
	errNoLink    = &httpError{http.StatusConflict, "link your YouTube channel first"}
)

type uploadChannel struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

type uploadState struct {
	State   string `json:"state"`
	Percent int    `json:"percent"`
	// URL is the video's page on YouTube, once YouTube has all of it.
	URL string `json:"url,omitempty"`
	// Note says why it waits or failed, or what to know about one that is there.
	Note string `json:"note,omitempty"`
}

type uploadSettings struct {
	// Available is false where the operator has not set this up. The rest is then empty.
	Available bool           `json:"available"`
	Channel   *uploadChannel `json:"channel"`
	Auto      bool           `json:"auto"`
	Privacy   string         `json:"privacy"`
	// Problem says why the link no longer works.
	Problem string `json:"problem,omitempty"`
	// Uploads are by recording.
	Uploads map[string]uploadState `json:"uploads"`
}

// uploadSettings answers GET, PATCH ({"auto": true, "privacy": "unlisted"}, either or both) and
// DELETE /api/channel/youtube with the signed-in streamer's settings.
func (h *Handler) uploadSettings(w http.ResponseWriter, r *http.Request) {
	settings := uploadSettings{Privacy: videoPrivacy[0], Uploads: map[string]uploadState{}}
	u, err := h.channelOwner(r)
	if err == nil {
		switch r.Method {
		case http.MethodPatch:
			err = h.setUploads(w, r, u.ID)
		case http.MethodDelete:
			err = h.unlinkYouTube(r.Context(), u.ID)
		}
	}
	if err == nil {
		settings.Available = true
		err = h.readUploads(r.Context(), u, &settings)
	}
	if err != nil && (err != errNoYouTube || r.Method != http.MethodGet) {
		h.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(settings)
}

func (h *Handler) readUploads(ctx context.Context, u *auth.User, settings *uploadSettings) error {
	var channel uploadChannel
	err := h.stats.db.QueryRow(ctx, `SELECT channel_id, channel_title, auto_since IS NOT NULL, privacy, coalesce(problem, '')
		FROM youtube_links WHERE user_id = $1`, u.ID).Scan(&channel.ID, &channel.Title, &settings.Auto, &settings.Privacy, &settings.Problem)
	switch {
	case err == nil:
		settings.Channel = &channel
	case !errors.Is(err, pgx.ErrNoRows):
		return err
	}
	// Without a link too: what was sent before is still on YouTube.
	rows, err := h.stats.db.Query(ctx, `SELECT recording, state, CASE WHEN size > 0 THEN (100 * sent / size)::integer ELSE 0 END,
			coalesce(video_id, ''), coalesce(note, '')
		FROM youtube_uploads WHERE broadcast = $1 AND state <> 'dropped'`, auth.Broadcast(u.Name))
	if err != nil {
		return err
	}
	var recording, video string
	var upload uploadState
	_, err = pgx.ForEachRow(rows, []any{&recording, &upload.State, &upload.Percent, &video, &upload.Note}, func() error {
		upload.URL = ""
		if video != "" {
			upload.URL = "https://www.youtube.com/watch?v=" + url.QueryEscape(video)
		}
		settings.Uploads[recording] = upload
		return nil
	})
	return err
}

func (h *Handler) setUploads(w http.ResponseWriter, r *http.Request, userID string) error {
	var req struct {
		Auto    *bool   `json:"auto"`
		Privacy *string `json:"privacy"`
	}
	if mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType != "application/json" {
		return &httpError{http.StatusUnsupportedMediaType, "send application/json"}
	}
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req) != nil {
		return &httpError{http.StatusBadRequest, "invalid JSON body"}
	}
	if req.Auto == nil && req.Privacy == nil {
		return &httpError{http.StatusBadRequest, "need auto, privacy or both"}
	}
	if req.Privacy != nil && !slices.Contains(videoPrivacy, *req.Privacy) {
		return &httpError{http.StatusBadRequest, "privacy: need private, unlisted or public"}
	}
	ctx := r.Context()
	return pgx.BeginFunc(ctx, h.stats.db, func(tx pgx.Tx) error {
		// Turning on what is on already does not pass over what has ended since.
		tag, err := tx.Exec(ctx, `UPDATE youtube_links SET privacy = coalesce($3, privacy),
				auto_since = CASE $2::boolean WHEN true THEN coalesce(auto_since, $4) WHEN false THEN NULL ELSE auto_since END
			WHERE user_id = $1`, userID, req.Auto, req.Privacy, h.now())
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errNoLink
		}
		// Both count for what is not on YouTube yet. A video's privacy is set as its upload begins,
		// so one under way begins again.
		if req.Privacy != nil {
			if _, err := tx.Exec(ctx, `UPDATE youtube_uploads SET state = 'waiting', privacy = $2, sealed_session = NULL, sent = 0, job = DEFAULT
				WHERE user_id = $1 AND state IN ('waiting', 'uploading') AND privacy <> $2`, userID, *req.Privacy); err != nil {
				return err
			}
		}
		if req.Auto != nil && !*req.Auto {
			_, err = tx.Exec(ctx, takeBack+"user_id = $1 AND by_itself AND state IN ('waiting', 'uploading')", userID)
		}
		return err
	})
}

// unlinkYouTube forgets the link, here and at Google, and what was not sent yet.
func (h *Handler) unlinkYouTube(ctx context.Context, userID string) error {
	var sealed []byte
	err := pgx.BeginFunc(ctx, h.stats.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, "DELETE FROM youtube_links WHERE user_id = $1 RETURNING sealed_token", userID).Scan(&sealed); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, "DELETE FROM youtube_uploads WHERE user_id = $1 AND state NOT IN ('processing', 'done')", userID); err != nil {
			return err
		}
		// YouTube has these, and nobody can ask about them any more.
		_, err := tx.Exec(ctx, "UPDATE youtube_uploads SET state = 'done', note = NULL WHERE user_id = $1 AND state = 'processing'", userID)
		return err
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	log.Printf("vod: user %s unlinked YouTube", userID)
	token, err := h.youtube.open(sealed, "token "+userID)
	if err == nil {
		err = h.youtube.revoke(ctx, token)
	}
	if err != nil {
		// Google may have ended it already. Its account page can too.
		log.Printf("vod: youtube: revoke the link of user %s: %v", userID, err)
	}
	return nil
}

// linkYouTube answers POST /api/channel/youtube/link with the address of Google's consent page.
func (h *Handler) linkYouTube(w http.ResponseWriter, r *http.Request) {
	if _, err := h.channelOwner(r); err != nil {
		h.fail(w, r, err)
		return
	}
	state := rand.Text()
	http.SetCookie(w, &http.Cookie{
		Name: linkCookie, Value: state, Path: "/", MaxAge: int(linkTime / time.Second),
		// Lax, or the browser would not send it as Google sends the streamer back.
		Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode,
	})
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(map[string]string{"url": h.youtube.consent(state)})
}

// linkedYouTube answers GET /api/channel/youtube/callback, where Google sends the streamer back
// to, and takes them on to the dashboard, which says how it went.
func (h *Handler) linkedYouTube(w http.ResponseWriter, r *http.Request) {
	outcome, err := h.link(r)
	if err != nil {
		log.Printf("vod: youtube: link: %v", err)
		outcome = "failed"
	}
	http.SetCookie(w, &http.Cookie{
		Name: linkCookie, Path: "/", MaxAge: -1, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode,
	})
	w.Header().Set("Cache-Control", "no-store")
	// The address that Google sent them to holds a code, which goes to no other page.
	w.Header().Set("Referrer-Policy", "no-referrer")
	http.Redirect(w, r, "/desk?youtube="+outcome+"#recordings", http.StatusSeeOther)
}

// link stores the channel that the streamer chose, and returns one word on how it went.
func (h *Handler) link(r *http.Request) (string, error) {
	u, err := h.channelOwner(r)
	var refused *httpError
	if errors.As(err, &refused) && refused.status == http.StatusUnauthorized {
		return "expired", nil
	}
	if err != nil {
		return "", err
	}
	ctx, q := r.Context(), r.URL.Query()
	cookie, err := r.Cookie(linkCookie)
	if err != nil || cookie.Value == "" || subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(q.Get("state"))) != 1 {
		return "expired", nil
	}
	if q.Get("code") == "" {
		return "refused", nil // access_denied: they said no.
	}
	grant, err := h.youtube.exchange(ctx, q.Get("code"))
	if err != nil {
		return "", err
	}
	if !grant.whole() {
		h.giveUp(ctx, grant)
		return "scopes", nil
	}
	id, title, err := h.youtube.channel(ctx, grant.Access)
	var known *youTubeError
	if (err == nil && id == "") || (errors.As(err, &known) && known.reason == "youtubeSignupRequired") {
		h.giveUp(ctx, grant)
		return "no-channel", nil
	}
	if err != nil {
		return "", err
	}
	err = pgx.BeginFunc(ctx, h.stats.db, func(tx pgx.Tx) error {
		var before string
		err := tx.QueryRow(ctx, "SELECT channel_id FROM youtube_links WHERE user_id = $1 FOR UPDATE", u.ID).Scan(&before)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO youtube_links (user_id, channel_id, channel_title, sealed_token) VALUES ($1, $2, $3, $4)
			ON CONFLICT (user_id) DO UPDATE SET channel_id = $2, channel_title = $3, sealed_token = $4, problem = NULL`,
			u.ID, id, title, h.youtube.seal(grant.Refresh, "token "+u.ID)); err != nil {
			return err
		}
		if before != "" && before != id {
			// What the other channel has begun or has does not go on here.
			if _, err := tx.Exec(ctx, `UPDATE youtube_uploads SET sealed_session = NULL, sent = 0, job = DEFAULT,
					state = CASE state WHEN 'processing' THEN 'done' ELSE 'waiting' END
				WHERE user_id = $1 AND state IN ('waiting', 'uploading', 'processing')`, u.ID); err != nil {
				return err
			}
		}
		_, err = tx.Exec(ctx, `UPDATE youtube_uploads SET next_at = $2, note = NULL, attempts = 0
			WHERE user_id = $1 AND state IN ('waiting', 'uploading')`, u.ID, h.now())
		return err
	})
	if err == nil {
		log.Printf("vod: user %s linked a YouTube channel", u.ID)
	}
	return "linked", err
}

// giveUp ends what was allowed but is of no use.
func (h *Handler) giveUp(ctx context.Context, grant youTubeGrant) {
	if err := h.youtube.revoke(ctx, cmp.Or(grant.Refresh, grant.Access)); err != nil {
		log.Printf("vod: youtube: revoke an unused link: %v", err)
	}
}

// uploadOne answers POST /api/vods/{broadcast}/{recording}/youtube: its streamer sends one
// recording, or again one that failed or that they took back.
func (h *Handler) uploadOne(w http.ResponseWriter, r *http.Request) {
	broadcast, recording, err := pathParts(r)
	var user string
	if err == nil {
		user, err = h.streamerOf(r, broadcast)
	}
	if err == nil && (h.youtube == nil || h.store == nil || h.stats == nil) {
		err = errNoYouTube
	}
	if err == nil {
		err = h.finishedForManaging(r.Context(), broadcast, recording)
	}
	if err == nil {
		err = h.queueOne(r.Context(), user, broadcast, recording)
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	log.Printf("vod: user %s: send %s/%s to YouTube", user, broadcast, recording)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusAccepted)
}

func (h *Handler) queueOne(ctx context.Context, userID, broadcast, recording string) error {
	return whileKept(ctx, h.stats.db, broadcast, recording, func(tx pgx.Tx) error {
		var privacy string
		var working bool
		err := tx.QueryRow(ctx, "SELECT privacy, problem IS NULL FROM youtube_links WHERE user_id = $1 FOR SHARE", userID).Scan(&privacy, &working)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			return errNoLink
		case err != nil:
			return err
		case !working:
			return &httpError{http.StatusConflict, "link your YouTube channel again first"}
		}
		tag, err := tx.Exec(ctx, `INSERT INTO youtube_uploads AS old (broadcast, recording, user_id, privacy, next_at)
			VALUES ($1, $2, $3, $4, $5)
			ON CONFLICT (broadcast, recording) DO UPDATE SET user_id = $3, by_itself = false, state = 'waiting', privacy = $4,
				sealed_session = NULL, sent = 0, size = 0, video_id = NULL, note = NULL, attempts = 0, next_at = $5, job = DEFAULT
			WHERE old.state IN ('failed', 'dropped')`, broadcast, recording, userID, privacy, h.now())
		if err == nil && tag.RowsAffected() == 0 {
			return &httpError{http.StatusConflict, "this recording has already been sent to YouTube"}
		}
		return err
	})
}
