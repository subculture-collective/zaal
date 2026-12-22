// Package chattoken makes the connection tokens that identify a signed-in user
// to chat. controld signs them and the Centrifugo gateways verify them with the
// same secret: https://centrifugal.dev/docs/server/authentication
package chattoken

import (
	"crypto/hmac"
	"crypto/sha256"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

const (
	// TTL is how long a token lasts. Clients fetch a new one before it expires,
	// so a sign-out or a change of role reaches chat within this time.
	TTL = 5 * time.Minute
	// MinSecretBytes is the shortest secret HS256 should be used with.
	MinSecretBytes = 32
)

// Identity is what the chat service learns about a signed-in user. It travels
// in the token's meta claim, which gateways pass to the chat service and never
// show to clients.
type Identity struct {
	Name string `json:"name"`
	Role string `json:"role"`
}

// Sign returns a token for the user that is valid until expires.
func Sign(secret []byte, userID string, identity Identity, expires time.Time) (string, error) {
	return jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub":  userID,
		"exp":  expires.Unix(),
		"meta": identity,
	}).SignedString(secret)
}

// Events grants one server-side subscription. The empty subject and absent
// chat metadata give the bearer only guest privileges on chat RPCs.
func Events(secret []byte, owner string, expires time.Time) (string, error) {
	return jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": "", "exp": expires.Unix(), "channels": []string{"events:" + owner},
	}).SignedString(secret)
}

// Source is an opaque renewal credential for one events-only browser source.
// generation is the owner's pairing count when it was made, so that replacing
// the pairing can end it.
func Source(secret []byte, owner string, generation int, expires time.Time) (string, error) {
	return jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub": owner, "gen": generation, "exp": expires.Unix(), "aud": []string{"events-source"},
	}).SignedString(sourceKey(secret))
}

// SourceOwner verifies a source credential and returns its channel owner and
// pairing generation. A credential made before generations is in the first.
func SourceOwner(secret []byte, token string) (string, int, error) {
	claims := jwt.MapClaims{}
	parsed, err := jwt.ParseWithClaims(token, claims, func(*jwt.Token) (any, error) { return sourceKey(secret), nil }, jwt.WithValidMethods([]string{"HS256"}), jwt.WithExpirationRequired(), jwt.WithAudience("events-source"))
	if err != nil || !parsed.Valid {
		return "", 0, jwt.ErrTokenInvalidClaims
	}
	owner, err := claims.GetSubject()
	if err != nil || owner == "" {
		return "", 0, jwt.ErrTokenInvalidSubject
	}
	generation, _ := claims["gen"].(float64)
	return owner, int(generation), nil
}

// sourceKey keeps source credentials out of the key space accepted by
// Centrifugo, which verifies the unmodified chat secret.
func sourceKey(secret []byte) []byte {
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte("zaal/events-source/v1"))
	return mac.Sum(nil)
}
