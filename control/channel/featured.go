package channel

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"mime"
	"net/http"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/auth"
)

// MaxSuggested is how many other channels a channel may suggest.
const MaxSuggested = 5

// Feature names the one playlist, clip or recording a channel puts first.
type Feature struct {
	Type string `json:"type"`
	ID   string `json:"id"`
}

type featured struct {
	Feature
	// Item is what the page draws, as Lookup gave it.
	Item any `json:"item,omitempty"`
}

type suggested struct {
	Name      string `json:"name"`
	Broadcast string `json:"broadcast"`
	AvatarURL string `json:"avatar_url"`
}

type home struct {
	Featured  *featured   `json:"featured"`
	Suggested []suggested `json:"suggested"`
}

// getFeatured answers what the channel page's home tab adds. A choice that can no longer be shown,
// because it was deleted, hidden or made private, is cleared here.
func (h *Handler) getFeatured(w http.ResponseWriter, r *http.Request) {
	channel := r.PathValue("channel")
	id, err := h.channel(r.Context(), channel)
	if err != nil {
		h.fail(w, err)
		return
	}
	reply, err := h.home(r.Context(), id, channel)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, reply)
}

func (h *Handler) home(ctx context.Context, id, channel string) (home, error) {
	reply := home{Suggested: []suggested{}}
	var choice Feature
	var others []string
	err := h.db.QueryRow(ctx, "SELECT featured_kind, featured_id, suggested::text[] FROM channel_info WHERE user_id = $1", id).
		Scan(&choice.Type, &choice.ID, &others)
	if errors.Is(err, pgx.ErrNoRows) {
		return reply, nil
	}
	if err != nil {
		return reply, err
	}
	if choice.Type != "" && h.Lookup != nil {
		item, err := h.Lookup(ctx, id, auth.Broadcast(channel), choice.Type, choice.ID)
		switch {
		case err != nil:
			// The bucket may be unreachable for a moment: keep the choice, show nothing now.
			log.Printf("channel: featured %s of %s: %v", choice.Type, channel, err)
		case item == nil:
			if _, err := h.db.Exec(ctx, `UPDATE channel_info SET featured_kind = '', featured_id = ''
				WHERE user_id = $1 AND featured_kind = $2 AND featured_id = $3`, id, choice.Type, choice.ID); err != nil {
				return reply, err
			}
		default:
			reply.Featured = &featured{choice, item}
		}
	}
	// In the streamer's order; an account that is gone or no longer streams drops out.
	rows, err := h.db.Query(ctx, `
		SELECT u.name, coalesce(c.avatar_url, ''), coalesce(c.avatar_file, '')
		FROM unnest($1::uuid[]) WITH ORDINALITY AS s(id, n)
		JOIN users u ON u.id = s.id AND u.role IN ('streamer', 'admin')
		LEFT JOIN channel_info c ON c.user_id = u.id
		ORDER BY s.n`, others)
	if err != nil {
		return reply, err
	}
	reply.Suggested, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (suggested, error) {
		var name, pasted, file string
		err := row.Scan(&name, &pasted, &file)
		lower := strings.ToLower(name)
		return suggested{name, auth.Broadcast(lower), AvatarURL(lower, file, pasted)}, err
	})
	return reply, err
}

// putFeatured replaces the featured item and the suggested channels. The body is
// {"featured": {"type", "id"} or null, "suggested": [channel names]}.
func (h *Handler) putFeatured(w http.ResponseWriter, r *http.Request) {
	u, id, err := h.editor(w, r, h.limit)
	if err != nil {
		h.fail(w, err)
		return
	}
	if mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type")); mediaType != "application/json" {
		h.fail(w, &httpError{http.StatusUnsupportedMediaType, "send application/json"})
		return
	}
	var body struct {
		Featured  *Feature `json:"featured"`
		Suggested []string `json:"suggested"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		h.fail(w, badRequest("invalid JSON body"))
		return
	}
	channel := r.PathValue("channel")
	var choice Feature
	if body.Featured != nil {
		choice = *body.Featured
		if !slices.Contains([]string{"playlist", "clip", "recording"}, choice.Type) || choice.ID == "" || len(choice.ID) > 64 {
			h.fail(w, badRequest("featured: a playlist, clip or recording and its id"))
			return
		}
		if h.Lookup == nil {
			h.fail(w, &httpError{http.StatusServiceUnavailable, "featuring is not configured"})
			return
		}
		item, err := h.Lookup(r.Context(), id, auth.Broadcast(channel), choice.Type, choice.ID)
		if err != nil {
			h.fail(w, err)
			return
		}
		if item == nil {
			h.fail(w, badRequest("featured: choose one of this channel’s own, not private or deleted"))
			return
		}
	}
	others, err := h.suggestedIDs(r.Context(), id, body.Suggested)
	if err != nil {
		h.fail(w, err)
		return
	}
	if _, err := h.db.Exec(r.Context(), `
		INSERT INTO channel_info (user_id, featured_kind, featured_id, suggested) VALUES ($1, $2, $3, $4::text[]::uuid[])
		ON CONFLICT (user_id) DO UPDATE SET featured_kind = EXCLUDED.featured_kind,
			featured_id = EXCLUDED.featured_id, suggested = EXCLUDED.suggested, updated_at = now()`,
		id, choice.Type, choice.ID, others); err != nil {
		h.fail(w, err)
		return
	}
	log.Printf("channel: user %s changed what channel %s features", u.ID, channel)
	reply, err := h.home(r.Context(), id, channel)
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, reply)
}

// suggestedIDs resolves channel names to account ids, each once, refusing the channel itself.
func (h *Handler) suggestedIDs(ctx context.Context, own string, names []string) ([]string, error) {
	ids := []string{}
	for _, name := range names {
		name = strings.ToLower(strings.TrimSpace(name))
		if name == "" {
			continue
		}
		id, err := h.channel(ctx, name)
		if errors.Is(err, errNoChannel) {
			return nil, badRequest("suggested: there is no channel %q", name)
		}
		if err != nil {
			return nil, err
		}
		if id == own {
			return nil, badRequest("suggested: your own channel is already here")
		}
		if !slices.Contains(ids, id) {
			ids = append(ids, id)
		}
	}
	if len(ids) > MaxSuggested {
		return nil, badRequest("suggested: at most %d channels", MaxSuggested)
	}
	return ids, nil
}
