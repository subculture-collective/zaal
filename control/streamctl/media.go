package streamctl

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg"
	"io"
	"log"
	"net/http"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/internal/response"
)

const maxMedia = 50 << 20

var uploads = make(chan struct{}, 2)

type item struct {
	File  string `json:"file"`
	Label string `json:"label"`
}

// Ignore the client's extension and MIME type. Limit the probe to a single
// container on stdin so playlists and external references cannot fetch URLs.
func mediaType(ctx context.Context, data []byte) (string, string) {
	if cfg, format, err := image.DecodeConfig(bytes.NewReader(data)); err == nil && cfg.Width > 0 && cfg.Height > 0 && cfg.Width <= 8192 && cfg.Height <= 8192 {
		switch format {
		case "png", "jpeg", "gif", "webp":
			return "image/" + format, format
		}
	}
	var demux, ext string
	switch http.DetectContentType(data) {
	case "video/mp4":
		demux, ext = "mov", "mp4"
	case "video/webm":
		demux, ext = "matroska", "webm"
	default:
		return "", ""
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "pipe", "-f", demux, "-select_streams", "V:0", "-show_entries", "stream=width,height,codec_name", "-of", "json", "pipe:0")
	cmd.Env = []string{}
	cmd.Stdin = bytes.NewReader(data)
	out, err := cmd.Output()
	var probe struct {
		Streams []struct {
			Width, Height int
			Codec         string `json:"codec_name"`
		}
	}
	if err != nil || json.Unmarshal(out, &probe) != nil || len(probe.Streams) != 1 {
		return "", ""
	}
	v := probe.Streams[0]
	if v.Width <= 0 || v.Height <= 0 || v.Width > 8192 || v.Height > 8192 {
		return "", ""
	}
	if (ext == "mp4" && v.Codec == "h264") || (ext == "webm" && (v.Codec == "vp8" || v.Codec == "vp9")) {
		return "video/" + ext, ext
	}
	return "", ""
}

func (h Handler) library(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(status int, msg string) { _ = response.WriteJSON(w, status, map[string]string{"error": msg}) }
	u, owner, ok := h.authorize(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	if r.Method == "GET" {
		rows, err := h.DB.Query(ctx, "SELECT file,label FROM streamctl_media WHERE channel_id=$1 ORDER BY created_at DESC", owner)
		if err == nil {
			items, err := pgx.CollectRows(rows, pgx.RowToStructByName[item])
			if err == nil {
				_ = response.WriteJSON(w, 200, map[string]any{"items": items, "canUpload": owner == u.ID && h.Store != nil})
				return
			}
		}
		fail(500, "Could not list media.")
		return
	}
	if owner != u.ID {
		fail(403, "Only the owner can upload media.")
		return
	}
	if h.Store == nil {
		fail(503, "Media storage unavailable.")
		return
	}
	label := strings.TrimSpace(r.URL.Query().Get("name"))
	if label == "" || len(label) > 255 {
		fail(400, "Choose a file with a shorter name.")
		return
	}
	select {
	case uploads <- struct{}{}:
		defer func() { <-uploads }()
	default:
		fail(429, "Uploads are busy. Try again shortly.")
		return
	}
	if r.ContentLength > maxMedia {
		fail(413, "Choose a file up to 50 MB.")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxMedia))
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		fail(413, "Choose a file up to 50 MB.")
		return
	}
	if err != nil {
		fail(400, "Could not read upload.")
		return
	}
	mime, ext := mediaType(ctx, data)
	if mime == "" {
		fail(415, "Choose PNG, JPEG, GIF, WebP, H.264 MP4 or VP8/VP9 WebM.")
		return
	}
	file := uuid.NewString() + "." + ext
	key := "media/" + r.PathValue("channel") + "/" + file
	if h.Store.Put(ctx, key, data, mime) != nil {
		fail(502, "Could not store media.")
		return
	}
	// Finish registration even if the uploader disconnects.
	save, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
	defer cancel()
	if _, err = h.DB.Exec(save, "INSERT INTO streamctl_media(channel_id,file,object_key,label,content_type) VALUES($1,$2,$3,$4,$5)", owner, file, key, label, mime); err != nil {
		if h.Store.Delete(save, key) != nil {
			log.Print("streamctl: failed to clean up upload")
		}
		fail(500, "Could not register media.")
		return
	}
	_ = response.WriteJSON(w, 201, item{file, label})
}

func (h Handler) serveMedia(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var key, mime string
	err := h.DB.QueryRow(ctx, "SELECT object_key,content_type FROM streamctl_media WHERE file=$1", r.PathValue("file")).Scan(&key, &mime)
	if errors.Is(err, pgx.ErrNoRows) {
		http.NotFound(w, r)
		return
	}
	if err != nil || h.Store == nil {
		http.Error(w, "Media unavailable", 503)
		return
	}
	headers := http.Header{}
	if v := r.Header.Get("Range"); v != "" {
		headers.Set("Range", v)
	}
	res, err := h.Store.Get(ctx, key, headers)
	if err != nil {
		http.Error(w, "Media unavailable", 502)
		return
	}
	defer res.Body.Close()
	w.Header().Set("Content-Type", mime)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Accept-Ranges", "bytes")
	if v := res.Header.Get("Content-Range"); v != "" {
		w.Header().Set("Content-Range", v)
	}
	if res.ContentLength >= 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(res.ContentLength, 10))
	}
	w.WriteHeader(res.StatusCode)
	_, _ = io.Copy(w, io.LimitReader(res.Body, maxMedia))
}

// CleanMedia retries queued object deletions across restarts.
func (h Handler) CleanMedia(ctx context.Context) {
	if h.Store == nil {
		return
	}
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		if err := h.cleanBatch(ctx); err != nil {
			log.Printf("streamctl media cleanup: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (h Handler) cleanBatch(ctx context.Context) error {
	rows, err := h.DB.Query(ctx, "SELECT object_key FROM streamctl_media_deletes ORDER BY queued_at LIMIT 100")
	if err != nil {
		return err
	}
	keys, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, key := range keys {
		if err := h.Store.Delete(ctx, key); err != nil {
			log.Print("streamctl: will retry media deletion")
			_, err = h.DB.Exec(ctx, "UPDATE streamctl_media_deletes SET queued_at=now() WHERE object_key=$1", key)
			if err != nil {
				return err
			}
			continue
		}
		if _, err = h.DB.Exec(ctx, "DELETE FROM streamctl_media_deletes WHERE object_key=$1", key); err != nil {
			return err
		}
	}
	return nil
}
