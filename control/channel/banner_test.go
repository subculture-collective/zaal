package channel

import (
	"bytes"
	"image"
	"image/color"
	"net/http"
	"strings"
	"testing"
)

func TestBannerIsScaledToAtMost1920Wide(t *testing.T) {
	for _, c := range []struct{ w, h, wantW, wantH int }{
		{1200, 300, 1200, 300},
		{3840, 960, 1920, 480},
	} {
		img, err := makeBanner(encodePNG(t, filled(c.w, c.h, color.NRGBA{R: 200, A: 255})))
		if err != nil {
			t.Fatal(err)
		}
		cfg, format, err := image.DecodeConfig(bytes.NewReader(img.data))
		if err != nil || format != "jpeg" || cfg.Width != c.wantW || cfg.Height != c.wantH {
			t.Errorf("%dx%d: %s %dx%d, %v; want jpeg %dx%d", c.w, c.h, format, cfg.Width, cfg.Height, err, c.wantW, c.wantH)
		}
	}
}

func TestBannerRefusesANarrowImage(t *testing.T) {
	_, err := makeBanner(encodePNG(t, filled(1199, 400, color.NRGBA{A: 255})))
	if statusOf(err) != http.StatusBadRequest {
		t.Fatalf("err = %v, want 400", err)
	}
}

func TestStreamerUploadsAndRemovesTheBanner(t *testing.T) {
	ct := newChannelTest(t)
	const path = "/api/channels/alice_1/banner"
	data := encodePNG(t, filled(1200, 300, color.NRGBA{G: 200, A: 255}))
	if rec := ct.raw("PUT", path, "bob_2", data); rec.Code != http.StatusForbidden {
		t.Fatalf("another user's upload = %d", rec.Code)
	}
	rec := ct.raw("PUT", path, "Alice_1", data)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload = %d %s", rec.Code, rec.Body)
	}
	url := ct.get("alice_1").BannerURL
	if !strings.HasPrefix(url, "/api/banners/alice_1/") || !strings.Contains(rec.Body.String(), url) {
		t.Fatalf("banner_url = %q, reply %s", url, rec.Body)
	}
	if served := ct.raw("GET", url, "", nil); served.Code != http.StatusOK || served.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatalf("served = %d %s", served.Code, served.Header().Get("Content-Type"))
	}
	if keys := ct.keys(); len(keys) != 1 || !strings.HasPrefix(keys[0], "banners/alice_1/") {
		t.Fatalf("stored %v", keys)
	}
	// A save of the info keeps the banner and cannot set it.
	if rec := ct.do("PUT", "/api/channels/alice_1/info", "Alice_1", Info{BannerURL: "https://example.test/x.png", Accent: "#AA0000"}); rec.Code != http.StatusOK {
		t.Fatalf("save = %d %s", rec.Code, rec.Body)
	}
	if info := ct.get("alice_1"); info.BannerURL != url || info.Accent != "#aa0000" {
		t.Fatalf("after a save: banner %q, accent %q", info.BannerURL, info.Accent)
	}
	if rec := ct.raw("DELETE", path, "Alice_1", nil); rec.Code != http.StatusNoContent {
		t.Fatalf("remove = %d", rec.Code)
	}
	if ct.get("alice_1").BannerURL != "" || len(ct.keys()) != 0 {
		t.Fatalf("after removal: %q, stored %v", ct.get("alice_1").BannerURL, ct.keys())
	}
	if served := ct.raw("GET", url, "", nil); served.Code != http.StatusNotFound {
		t.Fatalf("removed banner served: %d", served.Code)
	}
}

func TestCheckAccent(t *testing.T) {
	for _, bad := range []string{"red", "#abc", "#12345g", "#1234567", "url(x)"} {
		if _, err := Check(Info{Accent: bad}); statusOf(err) != http.StatusBadRequest {
			t.Errorf("%q: err = %v, want 400", bad, err)
		}
	}
}
