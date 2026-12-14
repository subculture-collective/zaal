package vod

import (
	"context"
	"errors"
	"log"
	"net/http"

	"github.com/jackc/pgx/v5"
)

// mayDelete reports whether the viewer may delete the clip: the viewer made it,
// or is the streamer whose channel it was made on (the account named like its
// broadcast, alice for alice.hang). Moderators and admins act through reports,
// not here.
func (c *Clips) mayDelete(ctx context.Context, viewer string, clip *Clip, stored *storedClip) (bool, error) {
	if viewer == stored.userID {
		return true, nil
	}
	var owner bool
	err := c.db.QueryRow(ctx, "SELECT lower(name) || '.hang' = $2 FROM users WHERE id = $1", viewer, clip.Broadcast).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	return owner, err
}

// remove answers DELETE /api/clips/{id}: 204 for the viewer who made the clip
// and for its channel's streamer, whenever they ask. The clip then answers 410
// like one whose recording is gone, and Sweep deletes its row 30 days later. A
// clip copies no media, so there is nothing in the bucket to delete.
func (c *Clips) remove(w http.ResponseWriter, r *http.Request) {
	h := c.vod
	userID, err := c.viewer(r)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if userID == "" {
		h.fail(w, r, &httpError{http.StatusUnauthorized, "sign in first"})
		return
	}
	clip, stored, err := c.load(r.Context(), r.PathValue("id"))
	if err == nil {
		// A clip that reports hid is as good as missing to those who may not open it.
		err = c.visible(r, stored)
	}
	var allowed bool
	if err == nil {
		allowed, err = c.mayDelete(r.Context(), userID, clip, stored)
	}
	if err == nil && !allowed {
		err = &httpError{http.StatusForbidden, "only the clip's creator or its channel's streamer can delete it"}
	}
	if err != nil {
		h.fail(w, r, err)
		return
	}
	tag, err := c.db.Exec(r.Context(), "UPDATE clips SET deleted_at = $2, gone_at = $2 WHERE id = $1 AND deleted_at IS NULL", clip.ID, h.now())
	if err != nil {
		h.fail(w, r, err)
		return
	}
	if tag.RowsAffected() == 0 {
		h.fail(w, r, errDeleted)
		return
	}
	log.Printf("vod: user %s deleted clip %s", userID, clip.ID)
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}
