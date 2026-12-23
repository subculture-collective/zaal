package session

import (
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// LL-HLS tokens let an edge (control/hlsedge, or a CDN's own script) serve one
// broadcast to whoever holds the URL, until they expire. A token is one path
// segment, before the broadcast's name:
//
//	https://edge.example/<expires>.<signature>/alice.hang/index.m3u8
//
// Playlists name their files by relative URLs, so every request a player makes
// carries the token, in Safari too, which cannot add a header or a query to them.
// The signature is Ed25519's, so an edge holds a public key and can sign nothing.

const (
	// DefaultHLSTTL is how long a token lasts unless HLS_TOKEN_TTL says otherwise.
	DefaultHLSTTL = time.Hour
	// MinHLSTTL leaves a player time to renew, which it does with a quarter left:
	// tokens lose up to a minute to rounding, and an edge on another server
	// refuses the last 30 s.
	MinHLSTTL = 5 * time.Minute
	MaxHLSTTL = 24 * time.Hour
	// hlsToken in the URL template stands for the token.
	hlsToken = "{token}"
)

const hlsPurpose = "zaal-hls-1"

// The purpose keeps a token apart from anything else its key may sign.
func nameMessage(purpose, name string, expires int64) []byte {
	return fmt.Appendf(nil, "%s\n%s\n%d", purpose, name, expires)
}

func signName(key ed25519.PrivateKey, purpose, name string, expires time.Time) string {
	unix := expires.Unix()
	return strconv.FormatInt(unix, 10) + "." + b64(ed25519.Sign(key, nameMessage(purpose, name, unix)))
}

// SignHLS returns the token for one broadcast.
func SignHLS(key ed25519.PrivateKey, broadcast string, expires time.Time) string {
	return signName(key, hlsPurpose, broadcast, expires)
}

var (
	ErrHLSToken   = errors.New("not a token for this broadcast")
	ErrHLSExpired = errors.New("the token has expired")
)

// VerifyHLS checks a token against each of keys, so that a new key can be
// accepted before the old one is dropped, and returns when it expires.
func VerifyHLS(keys []ed25519.PublicKey, token, broadcast string, now time.Time) (time.Time, error) {
	return verifyName(keys, hlsPurpose, token, broadcast, now)
}

func verifyName(keys []ed25519.PublicKey, purpose, token, name string, now time.Time) (time.Time, error) {
	text, signature, _ := strings.Cut(token, ".")
	unix, err := strconv.ParseInt(text, 10, 64)
	// One spelling only: +1 or 01 would be a second URL for the same token.
	if err != nil || strconv.FormatInt(unix, 10) != text {
		return time.Time{}, ErrHLSToken
	}
	raw, err := base64.RawURLEncoding.Strict().DecodeString(signature)
	if err != nil {
		return time.Time{}, ErrHLSToken
	}
	for _, key := range keys {
		if !ed25519.Verify(key, nameMessage(purpose, name, unix), raw) {
			continue
		}
		expires := time.Unix(unix, 0)
		if !now.Before(expires) {
			return expires, ErrHLSExpired
		}
		return expires, nil
	}
	return time.Time{}, ErrHLSToken
}

// ParseHLSKey reads a public key as `hlsedge public-key` prints it: the 32 bytes
// in base64url, the "x" of the key's JWK.
func ParseHLSKey(text string) (ed25519.PublicKey, error) {
	raw, err := base64.RawURLEncoding.DecodeString(text)
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("%q is not an Ed25519 public key in base64url", text)
	}
	return raw, nil
}

// HLSLinks makes the LL-HLS URLs handed to viewers.
type HLSLinks struct {
	// Template is the playlist's URL, with {broadcast} standing for the
	// broadcast's name and {token} for its token. Empty: no URL.
	Template string
	// Key signs the tokens. Without one the URL carries none.
	Key ed25519.PrivateKey
	TTL time.Duration
}

// For returns l with another template: a CDN's.
func (l HLSLinks) For(template string) HLSLinks {
	l.Template = template
	return l
}

// Check reports a key without a place for its tokens, which would leave the
// stream open, or the reverse, which no edge would serve.
func (l HLSLinks) Check() error {
	has := strings.Contains(l.Template, hlsToken)
	switch {
	case l.Key == nil && has:
		return errors.New("the LL-HLS URL has {token}, but there is no key to sign one")
	case l.Key == nil:
		return nil
	case !strings.Contains(l.Template, hlsToken+"/{broadcast}/"):
		return errors.New("tokens need {token}/{broadcast}/ in the LL-HLS URL")
	case l.TTL < MinHLSTTL || l.TTL > MaxHLSTTL:
		return fmt.Errorf("an LL-HLS token lasts %v to %v, not %v", MinHLSTTL, MaxHLSTTL, l.TTL)
	}
	return nil
}

// URL returns a broadcast's playlist and when the URL stops working, which is
// zero when it does not.
//
// Tokens expire on whole minutes, so viewers who ask in the same minute share
// one. An edge then checks few signatures, and a CDN that cannot leave the token
// out of its cache key still caches each file once a minute, not once a viewer.
func (l HLSLinks) URL(broadcast string, now time.Time) (string, time.Time) {
	url := strings.ReplaceAll(l.Template, "{broadcast}", broadcast)
	if l.Key == nil || url == "" {
		return url, time.Time{}
	}
	expires := now.Add(l.TTL).Truncate(time.Minute)
	return strings.ReplaceAll(url, hlsToken, SignHLS(l.Key, broadcast, expires)), expires
}
