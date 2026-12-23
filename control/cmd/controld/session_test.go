package main

import (
	"crypto/ed25519"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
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

func TestDeliveryConfigCDNs(t *testing.T) {
	_, key, _ := ed25519.GenerateKey(nil)
	jwk := filepath.Join(t.TempDir(), "hls.jwk")
	text := fmt.Sprintf(`{"kty":"OKP","crv":"Ed25519","d":%q}`, base64.RawURLEncoding.EncodeToString(key.Seed()))
	if err := os.WriteFile(jwk, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("RELAY_SIGNING_KEY", "")
	t.Setenv("RELAY_TOKEN_TTL", "")
	t.Setenv("HLS_TOKEN_TTL", "")
	path := filepath.Join(t.TempDir(), "delivery.json")
	t.Setenv("DELIVERY_CONFIG", path)
	const cdns = `{"cdns":[{"id":"a","vendor":"own","url":"https://a.example/{token}/{broadcast}/index.m3u8"}]`
	for name, tc := range map[string]struct {
		file, key, url string
		ok             bool
	}{
		"signed, without HLS_URL": {cdns + `}`, jwk, "", true},
		"signed, with it":         {cdns + `}`, jwk, "/hls/{token}/{broadcast}/index.m3u8", true},
		"a bad HLS_URL":           {cdns + `}`, jwk, "/hls/{broadcast}/index.m3u8", false},
		"no key for the token":    {cdns + `}`, "", "", false},
		"no token for the key":    {strings.Replace(cdns, "{token}/", "", 1) + `}`, jwk, "", false},
		"unsigned":                {strings.Replace(cdns, "{token}/", "", 1) + `}`, "", "", true},
		"a bad check stream":      {cdns + `,"cdn_check":{"broadcast":"a/b"}}`, jwk, "", false},
	} {
		t.Setenv("HLS_SIGNING_KEY", tc.key)
		t.Setenv("HLS_URL", tc.url)
		if err := os.WriteFile(path, []byte(tc.file), 0o600); err != nil {
			t.Fatal(err)
		}
		h, err := sessionHandler(true)
		if (err == nil) != tc.ok {
			t.Errorf("%s: %v", name, err)
		}
		if err == nil && tc.key != "" {
			url := h.Broker.PlaylistURL("https://a.example/{token}/{broadcast}/index.m3u8", "probe.hang")
			if strings.Contains(url, "{") || !strings.HasSuffix(url, "/probe.hang/index.m3u8") {
				t.Errorf("%s: the checks ask for %s", name, url)
			}
		}
	}
}
