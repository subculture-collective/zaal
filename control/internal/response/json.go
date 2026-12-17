// Package response writes HTTP responses for control handlers.
package response

import (
	"encoding/json"
	"net/http"
)

// WriteJSON commits status and encodes body. Callers set cache headers first.
func WriteJSON(w http.ResponseWriter, status int, body any) error {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	return json.NewEncoder(w).Encode(body)
}
