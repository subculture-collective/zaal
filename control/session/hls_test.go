package session

import (
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHLSTokens(t *testing.T) {
	path, pub := testKey(t)
	key, _, err := LoadKey(path)
	if err != nil {
		t.Fatal(err)
	}
	_, stranger, _ := ed25519.GenerateKey(nil)
	now := time.Unix(1_800_000_000, 0)
	later := now.Add(time.Hour)
	good := SignHLS(key, "alice.hang", later)
	expiry, signature, _ := strings.Cut(good, ".")
	flipped := "A" + signature[1:]
	if signature[0] == 'A' {
		flipped = "B" + signature[1:]
	}
	for name, c := range map[string]struct {
		token, broadcast string
		want             error
	}{
		"good":                       {good, "alice.hang", nil},
		"missing":                    {"", "alice.hang", ErrHLSToken},
		"the broadcast in its place": {"alice.hang", "index.m3u8", ErrHLSToken},
		"no signature":               {expiry, "alice.hang", ErrHLSToken},
		"another broadcast":          {good, "bob.hang", ErrHLSToken},
		"a longer name":              {good, "alice.hang2", ErrHLSToken},
		"a later expiry":             {"1900000000." + signature, "alice.hang", ErrHLSToken},
		"another spelling":           {"+" + good, "alice.hang", ErrHLSToken},
		"a changed signature":        {expiry + "." + flipped, "alice.hang", ErrHLSToken},
		"a padded signature":         {good + "==", "alice.hang", ErrHLSToken},
		"another key":                {SignHLS(stranger, "alice.hang", later), "alice.hang", ErrHLSToken},
		"expired":                    {SignHLS(key, "alice.hang", now), "alice.hang", ErrHLSExpired},
	} {
		if _, err := VerifyHLS([]ed25519.PublicKey{pub}, c.token, c.broadcast, now); !errors.Is(err, c.want) {
			t.Errorf("%s: %v, want %v", name, err, c.want)
		}
	}
	// A new key is accepted beside the old one.
	both := []ed25519.PublicKey{stranger.Public().(ed25519.PublicKey), pub}
	if expires, err := VerifyHLS(both, good, "alice.hang", now); err != nil || !expires.Equal(later) {
		t.Fatalf("with two keys: %v, %v", expires, err)
	}
}

// deploy/hlsedge/cdn checks the same token in JavaScript.
func TestHLSTokenFormat(t *testing.T) {
	key := ed25519.NewKeyFromSeed([]byte("zaal test key, never to be used!"))
	const want = "1800000000.yOcMCszb7cME-eq9IiLGjpyIq_EEuCmifTfPVarM99p84ojJS_38HcCLa2CIeP7UHA6ca0CQF0i07ErIgKPNAA"
	if got := SignHLS(key, "alice.hang", time.Unix(1_800_000_000, 0)); got != want {
		t.Fatalf("token %s, want %s; public key %s", got, want, b64(key.Public().(ed25519.PublicKey)))
	}
}

func TestHLSLinks(t *testing.T) {
	_, key, _ := ed25519.GenerateKey(nil)
	const signed = "https://edge.example/{token}/{broadcast}/index.m3u8"
	for name, c := range map[string]struct {
		links HLSLinks
		ok    bool
	}{
		"nothing":                  {HLSLinks{}, true},
		"open":                     {HLSLinks{Template: "/hls/{broadcast}/index.m3u8"}, true},
		"signed":                   {HLSLinks{Template: signed, Key: key, TTL: time.Hour}, true},
		"a token but no key":       {HLSLinks{Template: signed}, false},
		"a key but no token":       {HLSLinks{Template: "/hls/{broadcast}/index.m3u8", Key: key, TTL: time.Hour}, false},
		"a key but no URL":         {HLSLinks{Key: key, TTL: time.Hour}, false},
		"the token after the name": {HLSLinks{Template: "/{broadcast}/index.m3u8?t={token}", Key: key, TTL: time.Hour}, false},
		"too short":                {HLSLinks{Template: signed, Key: key, TTL: time.Minute}, false},
		"too long":                 {HLSLinks{Template: signed, Key: key, TTL: 25 * time.Hour}, false},
	} {
		if err := c.links.Check(); (err == nil) != c.ok {
			t.Errorf("%s: %v", name, err)
		}
	}
}

func TestHandlerSignsHLS(t *testing.T) {
	path, _ := testKey(t)
	signer, err := LoadSigner(path)
	if err != nil {
		t.Fatal(err)
	}
	// 20 s into a minute.
	now := time.Unix(1_800_000_020, 0)
	signer.Now = func() time.Time { return now }
	pub, key, _ := ed25519.GenerateKey(nil)
	h := &Handler{Signer: signer, Config: Config{TTL: time.Minute, HLS: HLSLinks{
		Template: "https://edge.example/{token}/{broadcast}/index.m3u8", Key: key, TTL: time.Hour,
	}}}
	ask := func(broadcast string) Reply {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/session?broadcast="+broadcast, nil))
		var reply Reply
		if err := json.NewDecoder(rec.Body).Decode(&reply); err != nil {
			t.Fatal(err)
		}
		return reply
	}
	reply := ask("alice.hang")
	rest, ok := strings.CutPrefix(reply.HLSURL, "https://edge.example/")
	token, file, _ := strings.Cut(rest, "/")
	if !ok || file != "alice.hang/index.m3u8" {
		t.Fatalf("hls_url %q", reply.HLSURL)
	}
	if _, err := VerifyHLS([]ed25519.PublicKey{pub}, token, "alice.hang", now); err != nil {
		t.Fatal(err)
	}
	// Rounded down to a whole minute.
	if reply.HLSExpiresIn != 3580 {
		t.Fatalf("hls_expires_in %d", reply.HLSExpiresIn)
	}
	// Viewers in the same minute share a URL.
	now = now.Add(30 * time.Second)
	if again := ask("alice.hang"); again.HLSURL != reply.HLSURL || again.HLSExpiresIn != 3550 {
		t.Fatalf("30 s later: %+v", again)
	}
	if other := ask("bob.hang"); strings.Contains(other.HLSURL, token) {
		t.Fatal("two broadcasts share a token")
	}
}
