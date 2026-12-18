package points

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/subculture-collective/zaal/control/auth"
	"github.com/subculture-collective/zaal/control/internal/response"
)

type apiError struct {
	status  int
	message string
}

func (e apiError) Error() string { return e.message }

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	d.DisallowUnknownFields()
	return d.Decode(v) == nil && d.Decode(new(any)) == io.EOF
}

type endpoint func(http.ResponseWriter, *http.Request, *auth.User) (any, error)

func route(mux *http.ServeMux, pattern string, session func(*http.Request) (*auth.User, error), handle endpoint) {
	mux.Handle(pattern, http.NewCrossOriginProtection().Handler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		u, err := session(r)
		var result any
		if err == nil {
			switch {
			case u == nil && r.Method != "GET":
				err = apiError{401, "Sign in first."}
			case r.PathValue("id") != "" && uuid.Validate(r.PathValue("id")) != nil:
				err = pgx.ErrNoRows
			default:
				result, err = handle(w, r, u)
			}
		}
		if err != nil {
			var problem apiError
			switch {
			case errors.As(err, &problem):
			case errors.Is(err, pgx.ErrNoRows):
				problem = apiError{404, "No matching item."}
			case errors.Is(err, ErrInsufficient):
				problem = apiError{409, "Not enough points."}
			default:
				problem = apiError{500, "Could not access channel points."}
			}
			_ = response.WriteJSON(w, problem.status, map[string]string{"error": problem.message})
			return
		}
		_ = response.WriteJSON(w, 200, result)
	})))
}

func channelID(r *http.Request, db *pgxpool.Pool) (string, error) {
	var id string
	err := db.QueryRow(r.Context(), "SELECT id FROM users WHERE lower(name)=lower($1) AND role IN ('streamer','admin')", r.PathValue("channel")).Scan(&id)
	return id, err
}
