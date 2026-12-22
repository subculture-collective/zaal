package follow

import (
	"net/http"
	"strconv"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/subculture-collective/zaal/control/auth"
)

// followerPage is how many followers one page of the list holds.
const followerPage = 50

type follower struct {
	Name       string    `json:"name"`
	FollowedAt time.Time `json:"followed_at"`
}

type followerList struct {
	// Total counts every follower, and Hidden those of them who do not show their name.
	Total  int `json:"total"`
	Hidden int `json:"hidden"`
	// Matches counts the named followers the search found, over all pages.
	Matches   int        `json:"matches"`
	PageSize  int        `json:"page_size"`
	Followers []follower `json:"followers"`
}

// followers answers GET /api/channel/followers: who follows the caller's own channel. A follower
// who hid their name from alerts is counted and nothing more. They are left out before the
// search and the paging, so neither a search nor a follow date can single them out.
func (h *Handler) followers(w http.ResponseWriter, r *http.Request) {
	u := h.signedIn(w, r)
	if u == nil {
		return
	}
	if u.Role != auth.Streamer && u.Role != auth.Admin {
		h.fail(w, &httpError{http.StatusForbidden, "only a channel's owner sees its followers"})
		return
	}
	query := r.URL.Query()
	name := query.Get("q")
	page := 1
	if s := query.Get("page"); s != "" {
		var err error
		if page, err = strconv.Atoi(s); err != nil || page < 1 || page > 1_000_000 {
			h.fail(w, &httpError{http.StatusBadRequest, "page is a number from 1"})
			return
		}
	}
	order := "DESC"
	switch query.Get("sort") {
	case "", "newest":
	case "oldest":
		order = "ASC"
	default:
		h.fail(w, &httpError{http.StatusBadRequest, "sort is newest or oldest"})
		return
	}
	if !utf8.ValidString(name) || len(name) > 100 {
		h.fail(w, &httpError{http.StatusBadRequest, "search for a shorter name"})
		return
	}
	// $2 is the search; every name holds the empty string.
	const from = ` FROM follows f JOIN users u ON u.id = f.follower_id
		LEFT JOIN follow_alert_preferences p ON p.user_id = f.follower_id
		WHERE f.channel_id = $1`
	const named = ` AND coalesce(p.show_name, true) AND strpos(lower(u.name), lower($2)) > 0`
	list := followerList{PageSize: followerPage}
	err := h.db.QueryRow(r.Context(), `SELECT count(*),
		count(*) FILTER (WHERE NOT coalesce(p.show_name, true)),
		count(*) FILTER (WHERE true`+named+`)`+from, u.ID, name).Scan(&list.Total, &list.Hidden, &list.Matches)
	if err != nil {
		h.fail(w, err)
		return
	}
	rows, err := h.db.Query(r.Context(), `SELECT u.name, f.created_at`+from+named+
		` ORDER BY f.created_at `+order+`, lower(u.name) LIMIT $3 OFFSET $4`,
		u.ID, name, followerPage, (page-1)*followerPage)
	if err != nil {
		h.fail(w, err)
		return
	}
	list.Followers, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (f follower, err error) {
		err = row.Scan(&f.Name, &f.FollowedAt)
		f.FollowedAt = f.FollowedAt.UTC()
		return f, err
	})
	if err != nil {
		h.fail(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}
