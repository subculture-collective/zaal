package vod

// Sending finished recordings to the streamer's own YouTube channel (#897): the job that does
// it, one recording at a time. The settings are in upload_settings.go.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf16"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/watchurl"
)

const (
	uploadPoll = time.Minute
	// uploadChunk is how much goes in one request, a multiple of 256 KiB as YouTube asks. What
	// a lost connection loses is at most that.
	uploadChunk = 64 << 20
	// chunkTimeout is for one of them, at about 300 kbit/s.
	chunkTimeout = 30 * time.Minute
	// accessFor is how long an access token is used. It is good for an hour.
	accessFor = 25 * time.Minute
	// shortest is what is sent by itself. A shorter one, such as a broadcast that failed to
	// start, can still be sent by hand.
	shortest = time.Minute
	// settled is how long the recorder has not written a recording that is sent by itself. After
	// a restart it goes on with the same one, and YouTube takes nothing more for a video it has.
	settled = 30 * time.Minute
	// mostTries is how often in a row something may go wrong, or YouTube not have processed a
	// video, at growing intervals of an hour at most: about two days.
	mostTries = 50
)

// upload is a row of youtube_uploads, and the link it goes through. Whatever is written about it
// names its job: a request that changes the row gives it another, and what was under way for the
// old one then no longer counts.
type upload struct {
	broadcast, recording, userID, name string
	job                                string
	state, privacy, video              string
	session, token                     []byte
	attempts                           int
}

func (u upload) sessionName(file *joined) string {
	return "upload " + u.broadcast + "/" + u.recording + " " + file.sum()
}

// uploadStop is why an upload did not go on, for its streamer.
type uploadStop struct {
	note string
	// wait is when it is tried again. 0 is never.
	wait time.Duration
	// link is set when it is the link that no longer works, and gone when there is nothing to
	// send any more.
	link, gone bool
}

func (e *uploadStop) Error() string { return e.note }

// RunUploads sends recordings to YouTube until ctx ends.
func (h *Handler) RunUploads(ctx context.Context) {
	if h.youtube == nil || h.store == nil || h.stats == nil {
		return
	}
	// skip holds the recordings that are not to be sent by themselves, to look at each once.
	skip := map[string]bool{}
	for {
		if err := h.queueUploads(ctx, skip); err != nil && ctx.Err() == nil {
			log.Printf("vod: youtube: %v", err)
		}
		for {
			more, err := h.uploadNext(ctx)
			if err != nil && ctx.Err() == nil {
				log.Printf("vod: youtube: %v", err)
			}
			if !more || err != nil {
				break
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(uploadPoll):
		}
	}
}

// queueUploads adds the recordings that have ended since their streamer turned this on.
func (h *Handler) queueUploads(ctx context.Context, skip map[string]bool) error {
	rows, err := h.stats.db.Query(ctx, `SELECT u.id, u.name, l.auto_since
		FROM youtube_links l JOIN users u ON u.id = l.user_id
		WHERE l.auto_since IS NOT NULL AND l.problem IS NULL AND u.role IN ('streamer', 'admin') ORDER BY 2`)
	if err != nil {
		return err
	}
	type streamer struct {
		ID, Name string
		Since    time.Time
	}
	streamers, err := pgx.CollectRows(rows, pgx.RowToStructByPos[streamer])
	if err != nil {
		return err
	}
	var failed []error
	for _, s := range streamers {
		if err := h.queueUploadsOf(ctx, s.ID, auth.Broadcast(s.Name), s.Since, skip); err != nil {
			failed = append(failed, fmt.Errorf("%s: %w", s.Name, err))
		}
	}
	return errors.Join(failed...)
}

func (h *Handler) queueUploadsOf(ctx context.Context, userID, broadcast string, since time.Time, skip map[string]bool) error {
	marks, err := h.marks(ctx, broadcast)
	if err != nil {
		return err
	}
	uploads, err := h.uploadStates(ctx, broadcast)
	if err != nil {
		return err
	}
	names, err := h.recordings(ctx, broadcast, func(id string) bool {
		return marks[id] != (recordingMark{}) || uploads[id] != "" || skip[broadcast+"/"+id]
	})
	if err != nil {
		return err
	}
	for _, name := range names {
		written, err := h.written(ctx, broadcast, name)
		if err != nil {
			return err
		}
		if written.IsZero() || h.now().Sub(written) < settled {
			continue
		}
		if written.Before(since) {
			skip[broadcast+"/"+name] = true
			continue
		}
		// What is remembered of it may be from before the recorder went on with it.
		h.forget(broadcast, name)
		index, finished, err := h.index(ctx, broadcast, name, sourceRendition)
		if err != nil {
			return err
		}
		if !finished {
			continue
		}
		if playable(index.Segments) < shortest {
			skip[broadcast+"/"+name] = true
			continue
		}
		// Its title is the channel's now, unless it was seen before.
		if _, err := h.stats.seen(ctx, broadcast, []string{name}); err != nil {
			return err
		}
		// Its streamer may have changed their mind since the first look, so these ask again.
		err = whileKept(ctx, h.stats.db, broadcast, name, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `INSERT INTO youtube_uploads (broadcast, recording, user_id, by_itself, privacy, next_at)
				SELECT $1, $2, user_id, true, privacy, $4 FROM youtube_links
				WHERE user_id = $3 AND auto_since <= $5 AND NOT EXISTS (SELECT FROM recording_stats
					WHERE broadcast = $1 AND recording = $2 AND hidden_at IS NOT NULL)
				FOR SHARE ON CONFLICT DO NOTHING`, broadcast, name, userID, h.now(), written)
			return err
		})
		if err != nil && err != errNoRecording {
			return err
		}
	}
	return nil
}

// uploadStates returns the state of each of a stream's uploads, by recording.
func (h *Handler) uploadStates(ctx context.Context, broadcast string) (map[string]string, error) {
	rows, err := h.stats.db.Query(ctx, "SELECT recording, state FROM youtube_uploads WHERE broadcast = $1", broadcast)
	if err != nil {
		return nil, err
	}
	states := map[string]string{}
	var name, state string
	_, err = pgx.ForEachRow(rows, []any{&name, &state}, func() error {
		states[name] = state
		return nil
	})
	return states, err
}

const (
	// dropUpload forgets the upload of a deleted recording, unless YouTube has all of it.
	dropUpload = "DELETE FROM youtube_uploads WHERE broadcast = $1 AND recording = $2 AND state NOT IN ('processing', 'done')"
	// takeBack is for an upload that its streamer does not want any more. The row stays, so that
	// the recording is not sent by itself again, only when they ask.
	takeBack = "UPDATE youtube_uploads SET state = 'dropped', sealed_session = NULL, note = NULL, job = DEFAULT WHERE "
)

// uploadNext takes the upload that is due the longest as far as it goes, and reports whether
// there was one.
func (h *Handler) uploadNext(ctx context.Context) (bool, error) {
	var u upload
	err := h.stats.db.QueryRow(ctx, `SELECT p.broadcast, p.recording, p.job, p.user_id, u.name, p.state, p.privacy,
			coalesce(p.video_id, ''), p.sealed_session, l.sealed_token, p.attempts
		FROM youtube_uploads p JOIN youtube_links l USING (user_id) JOIN users u ON u.id = p.user_id
		WHERE p.state IN ('waiting', 'uploading', 'processing') AND p.next_at <= $1 AND l.problem IS NULL
		ORDER BY p.next_at LIMIT 1`, h.now()).Scan(&u.broadcast, &u.recording, &u.job, &u.userID, &u.name, &u.state, &u.privacy,
		&u.video, &u.session, &u.token, &u.attempts)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if u.state == "processing" {
		err = h.checkVideo(ctx, u)
	} else {
		err = h.send(ctx, u)
	}
	if err == nil {
		return true, nil
	}
	if ctx.Err() != nil {
		return false, ctx.Err() // It goes on after the restart.
	}
	stop := whyStopped(err, u.attempts)
	if err != errStillProcessing {
		log.Printf("vod: youtube: %s/%s: %v", u.broadcast, u.recording, err)
	}
	switch {
	case u.state == "processing" && stop.wait > 0:
		stop.note = "" // YouTube has it, so nothing here is for the streamer to know.
	case stop.wait > 0 && stop.note == "" && u.attempts >= mostTries:
		stop = &uploadStop{note: "Zaal tried for two days and could not send this video. You can try again."}
	}
	switch {
	case stop.gone:
		_, err = h.stats.db.Exec(ctx, "DELETE FROM youtube_uploads WHERE job = $1", u.job)
	case stop.link:
		// Unless they have linked again meanwhile.
		_, err = h.stats.db.Exec(ctx, "UPDATE youtube_links SET problem = $3 WHERE user_id = $1 AND sealed_token = $2", u.userID, u.token, stop.note)
	default:
		// A limit is YouTube's answer, not something that goes wrong.
		_, err = h.stats.db.Exec(ctx, `UPDATE youtube_uploads SET note = nullif($2, ''), next_at = $3,
				attempts = CASE $2 WHEN '' THEN attempts + 1 ELSE 0 END,
				state = CASE WHEN $4 THEN 'failed' WHEN state = 'uploading' THEN 'waiting' ELSE state END
			WHERE job = $1`,
			u.job, stop.note, h.now().Add(stop.wait), stop.wait == 0)
	}
	return true, err
}

// whyStopped turns what went wrong into what happens next.
func whyStopped(err error, attempts int) *uploadStop {
	// A minute, then two, up to an hour.
	again := &uploadStop{wait: min(time.Minute<<min(attempts, 6), time.Hour)}
	var stop *uploadStop
	if errors.As(err, &stop) {
		return stop
	}
	var ours *httpError
	if errors.As(err, &ours) {
		switch ours.status {
		case http.StatusNotFound:
			return &uploadStop{gone: true}
		case http.StatusConflict:
			return again // Its last segments are still being stored.
		}
		return &uploadStop{note: ours.reason}
	}
	var refused *youTubeError
	if !errors.As(err, &refused) {
		return again
	}
	switch refused.reason {
	case "invalid_client":
		return again // The operator's to repair, not the streamer's.
	case "invalid_grant", "insufficientPermissions", "authError", "youtubeSignupRequired":
		return &uploadStop{link: true, note: "YouTube no longer accepts this link. Link your channel again, and the uploads go on."}
	case "quotaExceeded", "rateLimitExceeded", "userRateLimitExceeded":
		return &uploadStop{wait: time.Hour, note: "YouTube takes no more videos from Zaal today. This one waits its turn."}
	case "uploadLimitExceeded":
		return &uploadStop{wait: 3 * time.Hour, note: "Your YouTube channel has reached its daily limit. This one waits until YouTube takes more."}
	case "forbidden":
		return &uploadStop{note: "YouTube does not let your channel upload now. See what YouTube Studio says, then try again."}
	}
	if refused.status >= 500 || refused.status == http.StatusTooManyRequests || refused.status == http.StatusRequestTimeout {
		return again
	}
	return &uploadStop{note: "YouTube refused this video (" + strings.TrimPrefix(refused.Error(), "youtube: ") + ")."}
}

// send uploads a recording, going on where an earlier try stopped.
func (h *Handler) send(ctx context.Context, u upload) error {
	h.forget(u.broadcast, u.recording) // The recorder may have gone on with it.
	if err := h.finishedForManaging(ctx, u.broadcast, u.recording); err != nil {
		return err
	}
	file, err := h.joined(ctx, u.broadcast, u.recording)
	if err != nil {
		return err
	}
	var access string
	var asked time.Time
	renew := func() error {
		if time.Since(asked) < accessFor {
			return nil
		}
		refresh, err := h.youtube.open(u.token, "token "+u.userID)
		if err != nil {
			// Sealed with a key that this server no longer has.
			return &youTubeError{reason: "invalid_grant"}
		}
		access, err = h.youtube.access(ctx, refresh)
		asked = time.Now()
		return err
	}
	if err := renew(); err != nil {
		return err
	}

	var has int64
	var video string
	// An address that does not open was for another file, or sealed with another key.
	session, err := h.youtube.open(u.session, u.sessionName(file))
	if err == nil {
		has, video, err = h.youtube.put(ctx, access, session, nil, 0, 0, file.size)
		if err != nil && !errors.Is(err, errUploadGone) {
			return err
		}
	}
	if err != nil {
		if session, err = h.beginUpload(ctx, u, access, file); err != nil {
			return err
		}
	}
	for video == "" {
		if err := h.noteProgress(ctx, u, has); err != nil {
			return err
		}
		if err := renew(); err != nil {
			return err
		}
		n := min(h.youtube.chunk, file.size-has)
		if n <= 0 {
			return errors.New("youtube: has all of it and no video")
		}
		had := has
		chunk, cancel := context.WithTimeout(ctx, chunkTimeout)
		go h.stopWhenTakenBack(chunk, cancel, u)
		// A new reader for each part: the last request may still be reading when its answer is in.
		reader := h.reader(chunk, u.broadcast, u.recording, file, nil)
		reader.at = had
		has, video, err = h.youtube.put(chunk, access, session, io.LimitReader(reader, n), had, n, file.size)
		cancel()
		if err != nil {
			return err
		}
		if video == "" && has <= had {
			return errors.New("youtube: took none of a part")
		}
	}
	log.Printf("vod: youtube: sent %s/%s, %d bytes", u.broadcast, u.recording, file.size)
	tag, err := h.stats.db.Exec(ctx, `UPDATE youtube_uploads SET state = 'processing', video_id = $2, sent = size, sealed_session = NULL,
			note = NULL, attempts = 0, next_at = $3
		WHERE job = $1`, u.job, video, h.now().Add(time.Minute))
	if err != nil || tag.RowsAffected() > 0 {
		return err
	}
	// Taken back or changed too late. The video is there, so its streamer has to know.
	_, err = h.stats.db.Exec(ctx, `INSERT INTO youtube_uploads (broadcast, recording, user_id, privacy, next_at, state, video_id, note)
		VALUES ($1, $2, $3, $4, $5, 'done', $6, $7)
		ON CONFLICT (broadcast, recording) DO UPDATE SET state = 'done', video_id = $6, note = $7, sealed_session = NULL, job = DEFAULT`,
		u.broadcast, u.recording, u.userID, u.privacy, h.now(), video,
		"YouTube already had this video when you changed your mind. Change or delete it in YouTube Studio.")
	return err
}

// stopWhenTakenBack ends a part that is being sent once its upload is not wanted any more, so
// that the last one does not make a video of it.
func (h *Handler) stopWhenTakenBack(ctx context.Context, stop context.CancelFunc, u upload) {
	for {
		select {
		case <-ctx.Done():
			return
		case <-time.After(h.youtube.look):
		}
		var wanted bool
		if err := h.stats.db.QueryRow(ctx, "SELECT EXISTS (SELECT FROM youtube_uploads WHERE job = $1)", u.job).Scan(&wanted); err == nil && !wanted {
			stop()
			return
		}
	}
}

// beginUpload tells YouTube what is coming and keeps where to send it.
func (h *Handler) beginUpload(ctx context.Context, u upload, access string, file *joined) (string, error) {
	stats, err := h.stats.seen(ctx, u.broadcast, []string{u.recording})
	if err != nil {
		return "", err
	}
	index, _, err := h.index(ctx, u.broadcast, u.recording, sourceRendition)
	if err != nil {
		return "", err
	}
	day := ""
	if start := index.Segments[0].Capture; start != nil {
		day = " on " + start.UTC().Format("2 January 2006")
	}
	title := videoTitle(stats[u.recording].title)
	if title == "" {
		title = videoTitle(u.name + " live" + day)
	}
	description := "Streamed live on Zaal" + day + ": " + h.youtube.site + watchurl.Path(url.Values{"broadcast": {u.broadcast}})
	session, err := h.youtube.begin(ctx, access, title, description, u.privacy, file.size)
	if err != nil {
		return "", err
	}
	_, err = h.stats.db.Exec(ctx, "UPDATE youtube_uploads SET sealed_session = $2, size = $3, sent = 0 WHERE job = $1",
		u.job, h.youtube.seal(session, u.sessionName(file)), file.size)
	return session, err
}

// noteProgress keeps how much YouTube has, and stops an upload that its streamer took back.
func (h *Handler) noteProgress(ctx context.Context, u upload, has int64) error {
	tag, err := h.stats.db.Exec(ctx, `UPDATE youtube_uploads SET state = 'uploading', note = NULL,
			attempts = CASE WHEN $2 > sent THEN 0 ELSE attempts END, sent = $2
		WHERE job = $1`, u.job, has)
	if err == nil && tag.RowsAffected() == 0 {
		err = &uploadStop{gone: true, note: "taken back"}
	}
	return err
}

// videoTitle is a title as YouTube takes it: 100 characters, and no angle brackets.
func videoTitle(title string) string {
	runes := []rune(strings.TrimSpace(strings.NewReplacer("<", "", ">", "").Replace(title)))
	for len(utf16.Encode(runes)) > 100 {
		runes = runes[:len(runes)-1]
	}
	return string(runes)
}

var errStillProcessing = errors.New("youtube: not processed yet")

// checkVideo asks whether YouTube could process a video, which it says some time after it has it.
func (h *Handler) checkVideo(ctx context.Context, u upload) error {
	refresh, err := h.youtube.open(u.token, "token "+u.userID)
	if err != nil {
		return &youTubeError{reason: "invalid_grant"}
	}
	access, err := h.youtube.access(ctx, refresh)
	if err != nil {
		return err
	}
	state, reason, err := h.youtube.progress(ctx, access, u.video)
	if err != nil {
		return err
	}
	switch {
	case state == "processed", state == "uploaded" && u.attempts >= mostTries:
		log.Printf("vod: youtube: %s/%s is on YouTube", u.broadcast, u.recording)
		_, err = h.stats.db.Exec(ctx, "UPDATE youtube_uploads SET state = 'done', note = NULL WHERE job = $1", u.job)
		return err
	case state == "uploaded":
		return errStillProcessing
	case state == "":
		return &uploadStop{note: "This video is no longer on YouTube."}
	case reason == "length":
		return &uploadStop{note: "YouTube takes videos longer than 15 minutes only from verified channels. Verify yours at youtube.com/verify, then try again."}
	}
	return &uploadStop{note: "YouTube could not use this video (" + state + ", " + reason + ")."}
}
