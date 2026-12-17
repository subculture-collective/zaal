package response

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestWriteJSON(t *testing.T) {
	for _, cache := range []string{"", "no-cache", "no-store", "private"} {
		w := httptest.NewRecorder()
		if cache != "" {
			w.Header().Set("Cache-Control", cache)
		}
		w.Header().Set("Content-Type", "text/plain")
		if err := WriteJSON(w, http.StatusCreated, "<&"); err != nil {
			t.Fatal(err)
		}
		res := w.Result()
		res.Body.Close()
		if res.StatusCode != 201 || res.Header.Get("Content-Type") != "application/json" || res.Header.Get("Cache-Control") != cache || w.Body.String() != `"\u003c\u0026"`+"\n" {
			t.Fatalf("cache %q: got %d %v %q", cache, res.StatusCode, res.Header, w.Body.String())
		}
	}
}

func TestWriteJSONEncodingError(t *testing.T) {
	w := httptest.NewRecorder()
	if err := WriteJSON(w, http.StatusAccepted, make(chan int)); err == nil || w.Code != http.StatusAccepted {
		t.Fatalf("got status %d, error %v", w.Code, err)
	}
}
