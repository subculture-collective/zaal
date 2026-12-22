package vod

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

// FeaturedPlaylist is a playlist as a channel page lists it.
type FeaturedPlaylist struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Items int    `json:"items"`
}

// Featured returns what the channel of broadcast, owned by the account owner, may put first on its
// page (control/channel): one of the owner's playlists that is not private, a clip of the channel
// or one of its finished recordings. It returns nil for anything else, deleted and hidden things
// included, and an error when it cannot tell.
func (c *Clips) Featured(ctx context.Context, owner, broadcast, kind, id string) (any, error) {
	switch kind {
	case "playlist":
		p := FeaturedPlaylist{ID: id}
		err := c.db.QueryRow(ctx, `SELECT p.title, (SELECT count(*) FROM playlist_items i
				LEFT JOIN clips c ON c.id = i.clip_id
				WHERE i.playlist_id = p.id AND c.hidden_at IS NULL AND c.gone_at IS NULL)
			FROM playlists p WHERE p.id = $1 AND p.owner_id = $2 AND p.visibility <> 'private'`, id, owner).
			Scan(&p.Title, &p.Items)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		return p, nil
	case "clip":
		if c.vod.store == nil {
			return nil, errors.New("recordings are not configured")
		}
		clip, err := c.Public(ctx, id)
		if err != nil || clip == nil || clip.Broadcast != broadcast {
			return nil, err
		}
		return clip, nil
	case "recording":
		if c.vod.store == nil || c.vod.stats == nil {
			return nil, errors.New("recordings are not configured")
		}
		recording, err := c.vod.Public(ctx, broadcast, id)
		if err != nil || recording == nil {
			return nil, err
		}
		return recording, nil
	}
	return nil, nil
}
