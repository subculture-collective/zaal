package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDeliveryConfig(t *testing.T) {
	t.Setenv("RELAY_SIGNING_KEY", "")
	t.Setenv("RELAY_TOKEN_TTL", "")
	t.Setenv("DELIVERY_CONFIG", "")
	if h, err := sessionHandler(true); err != nil || h.Broker != nil {
		t.Fatalf("without DELIVERY_CONFIG: broker %v, %v", h.Broker, err)
	}
	path := filepath.Join(t.TempDir(), "delivery.json")
	t.Setenv("DELIVERY_CONFIG", path)
	if _, err := sessionHandler(true); err == nil {
		t.Error("a missing file was accepted")
	}
	file := `{"relays":[{"id":"a","region":"home","vendor":"own","url":"https://a.example","health_url":"https://a.example/health"}],"default_region":"home"}`
	if err := os.WriteFile(path, []byte(file), 0o600); err != nil {
		t.Fatal(err)
	}
	if h, err := sessionHandler(true); err != nil || h.Broker == nil || !h.TrustProxy {
		t.Errorf("handler %+v, %v", h, err)
	}
}
