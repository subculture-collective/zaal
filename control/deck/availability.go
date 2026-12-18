package deck

import (
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/subculture-collective/zaal/control/internal/response"
)

// Check both the caller and the authors against current grants in the same
// statement. Membership here grants no producer or event feed permissions.
const availabilityTeam = `WITH team AS NOT MATERIALIZED (
 SELECT c.id AS channel_id, u.id AS user_id, u.name
 FROM users c JOIN users u ON (
   u.id=c.id OR u.role IN ('admin','moderator')
   OR EXISTS (SELECT FROM channel_moderators WHERE channel_id=c.id AND user_id=u.id)
   OR EXISTS (SELECT FROM deck_helpers WHERE channel_id=c.id AND user_id=u.id)
 )
 WHERE lower(c.name)=lower($1) AND c.role IN ('streamer','admin')
) `

func (h *Handler) availability(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	fail := func(code int, msg string) { _ = response.WriteJSON(w, code, map[string]string{"error": msg}) }
	internal := func() { fail(500, "Could not access team availability.") }
	u, err := h.user(r)
	if err != nil {
		internal()
		return
	}
	if u == nil {
		fail(401, "Sign in first.")
		return
	}

	ctx := r.Context()
	channel := r.PathValue("channel")
	if r.Method == "PUT" {
		var in struct {
			Status string `json:"status"`
			Note   string `json:"note"`
		}
		media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
		dec.DisallowUnknownFields()
		if media != "application/json" || dec.Decode(&in) != nil || dec.Decode(new(any)) != io.EOF ||
			(in.Status != "green" && in.Status != "yellow" && in.Status != "red") ||
			strings.ContainsRune(in.Note, 0) || utf8.RuneCountInString(in.Note) > 200 {
			fail(400, "Choose green, yellow or red and use up to 200 characters for your note.")
			return
		}
		tag, err := h.db.Exec(ctx, availabilityTeam+`
 INSERT INTO deck_availability(channel_id,user_id,status,note,expires_at)
 SELECT channel_id,user_id,$3,$4,now()+interval '6 hours' FROM team WHERE user_id=$2
 ON CONFLICT (channel_id,user_id) DO UPDATE SET
 status=excluded.status,note=excluded.note,expires_at=excluded.expires_at`, channel, u.ID, in.Status, strings.TrimSpace(in.Note))
		if err != nil {
			internal()
			return
		}
		if tag.RowsAffected() == 0 {
			fail(403, "Deck team access required.")
			return
		}
		w.WriteHeader(204)
		return
	}

	var result json.RawMessage
	err = h.db.QueryRow(ctx, availabilityTeam+`
 SELECT coalesce((
   SELECT json_agg(json_build_object('name',t.name,'status',a.status,'note',a.note,
     'remaining_ms',floor(extract(epoch FROM a.expires_at-now())*1000)) ORDER BY lower(t.name))
   FROM deck_availability a JOIN team t USING (channel_id,user_id)
   WHERE a.channel_id=me.channel_id AND a.expires_at>now()
 ),'[]') FROM team me WHERE me.user_id=$2`, channel, u.ID).Scan(&result)
	if errors.Is(err, pgx.ErrNoRows) {
		fail(403, "Deck team access required.")
		return
	}
	if err != nil {
		internal()
		return
	}
	_ = response.WriteJSON(w, 200, result)
}
