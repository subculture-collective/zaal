// Package chattoken makes the connection tokens that identify a signed-in user
// to chat. controld signs them and the Centrifugo gateways verify them with the
// same secret: https://centrifugal.dev/docs/server/authentication
package chattoken

import (
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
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

// Audiences of the two tokens a remote gateway handles, so that neither passes for the other.
const (
	remoteAudience = "zaal-chat-gateway"
	proofAudience  = "zaal-chat-proof"
)

// Proof is who sent a call through a remote gateway, and the one channel they may act in.
type Proof struct {
	UserID, Name, Role, Channel string
}

type proofClaims struct {
	Identity
	Channel string `json:"channel"`
	jwt.RegisteredClaims
}

// SignRemote returns a connection token for a gateway on somebody else's server, which holds
// only the public key and so can make none. What such a gateway says about its users is not
// believed either: the token's meta claim carries a second signed token, the proof, which the
// gateway passes on with every call and the chat service checks for itself. The gateways at
// home take only tokens made with the shared secret, so this one is of no use there.
func SignRemote(key ed25519.PrivateKey, who Proof, expires time.Time) (string, error) {
	proof, err := jwt.NewWithClaims(jwt.SigningMethodEdDSA, proofClaims{
		Identity: Identity{Name: who.Name, Role: who.Role},
		Channel:  who.Channel,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject: who.UserID, Audience: jwt.ClaimStrings{proofAudience}, ExpiresAt: jwt.NewNumericDate(expires),
		},
	}).SignedString(key)
	if err != nil {
		return "", err
	}
	return jwt.NewWithClaims(jwt.SigningMethodEdDSA, jwt.MapClaims{
		"sub":  who.UserID,
		"aud":  remoteAudience,
		"exp":  expires.Unix(),
		"meta": map[string]string{"proof": proof},
	}).SignedString(key)
}

// proofLeeway covers a call made while the client renews its token: a gateway keeps a
// connection for some seconds after its token expires.
const proofLeeway = 30 * time.Second

// CheckProof verifies a proof and returns what it says.
func CheckProof(key ed25519.PublicKey, proof string) (Proof, error) {
	var claims proofClaims
	_, err := jwt.ParseWithClaims(proof, &claims, func(*jwt.Token) (any, error) { return key, nil },
		jwt.WithValidMethods([]string{"EdDSA"}), jwt.WithExpirationRequired(),
		jwt.WithAudience(proofAudience), jwt.WithLeeway(proofLeeway))
	if err != nil {
		return Proof{}, err
	}
	if claims.Subject == "" || claims.Name == "" || claims.Channel == "" {
		return Proof{}, jwt.ErrTokenInvalidClaims
	}
	return Proof{UserID: claims.Subject, Name: claims.Name, Role: claims.Role, Channel: claims.Channel}, nil
}

// LoadPrivateKey reads the Ed25519 key that signs for remote gateways, as
// `openssl genpkey -algorithm ed25519` writes it.
func LoadPrivateKey(path string) (ed25519.PrivateKey, error) {
	return loadKey[ed25519.PrivateKey](path, x509.ParsePKCS8PrivateKey)
}

// LoadPublicKey reads its public half, as `openssl pkey -pubout` writes it.
func LoadPublicKey(path string) (ed25519.PublicKey, error) {
	return loadKey[ed25519.PublicKey](path, x509.ParsePKIXPublicKey)
}

func loadKey[K any](path string, parse func([]byte) (any, error)) (K, error) {
	var none K
	data, err := os.ReadFile(path)
	if err != nil {
		return none, err
	}
	block, _ := pem.Decode(data)
	if block == nil {
		return none, errors.New("no PEM block in " + path)
	}
	parsed, err := parse(block.Bytes)
	if err != nil {
		return none, fmt.Errorf("%s: %w", path, err)
	}
	key, ok := parsed.(K)
	if !ok {
		return none, fmt.Errorf("%s: %T, need %T", path, parsed, none)
	}
	return key, nil
}

// sourceKey keeps source credentials out of the key space accepted by
// Centrifugo, which verifies the unmodified chat secret.
func sourceKey(secret []byte) []byte {
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte("zaal/events-source/v1"))
	return mac.Sum(nil)
}
