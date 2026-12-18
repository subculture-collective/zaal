package points

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type Settings struct {
	Follow int32 `json:"follow_bonus"`
	Chat   int32 `json:"first_chat"`
	Watch  int32 `json:"watch_award"`
	Cap    int32 `json:"hourly_cap"`
}

func readSettings(ctx context.Context, db interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, channel string) (Settings, error) {
	var s Settings
	err := db.QueryRow(ctx, "SELECT follow_bonus,first_chat,watch_award,hourly_cap FROM point_settings WHERE channel_id=$1", channel).Scan(&s.Follow, &s.Chat, &s.Watch, &s.Cap)
	if errors.Is(err, pgx.ErrNoRows) {
		return Settings{Follow: 300, Chat: 10, Watch: 10, Cap: 200}, nil
	}
	return s, err
}

func Routes(mux *http.ServeMux, db *pgxpool.Pool, user func(*http.Request) (*auth.User, error)) {
	mux.HandleFunc("GET /api/channels/{channel}/points", balanceHandler(db, user))
	settings := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		fail := func(status int, message string) {
			_ = response.WriteJSON(w, status, map[string]string{"error": message})
		}
		u, err := user(r)
		if err != nil {
			fail(500, "could not check account")
			return
		}
		if u == nil {
			fail(401, "sign in first")
			return
		}
		if u.Role != auth.Streamer && u.Role != auth.Admin {
			fail(403, "channel owner required")
			return
		}
		ctx := r.Context()
		var s Settings
		if r.Method == "GET" {
			s, err = readSettings(ctx, db, u.ID)
		} else {
			s = Settings{-1, -1, -1, -1}
			d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
			d.DisallowUnknownFields()
			if d.Decode(&s) != nil || d.Decode(new(any)) != io.EOF || min(s.Follow, s.Chat, s.Watch, s.Cap) < 0 {
				fail(400, "enter four non-negative whole numbers")
				return
			}
			_, err = db.Exec(ctx, `INSERT INTO point_settings(channel_id,follow_bonus,first_chat,watch_award,hourly_cap)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(channel_id) DO UPDATE SET follow_bonus=$2,first_chat=$3,watch_award=$4,hourly_cap=$5`, u.ID, s.Follow, s.Chat, s.Watch, s.Cap)
		}
		if err != nil {
			fail(500, "could not access point settings")
			return
		}
		_ = response.WriteJSON(w, 200, s)
	})
	mux.Handle("GET /api/me/points", settings)
	mux.Handle("PUT /api/me/points", http.NewCrossOriginProtection().Handler(settings))
}
