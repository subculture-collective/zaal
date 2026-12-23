package session

import (
	"crypto/ed25519"
	"encoding/base64"
	"fmt"
	"time"
)

// A usage token lets the broker ask a relay on another machine how busy it is
// (delivery.Relay.UsageURL). It is for one relay and a minute, and signed with the
// key the relay already checks viewers' tokens against, so no new secret goes to
// that machine. A viewer's token is a different message and does not pass for one.
const (
	usagePurpose  = "zaal-relay-usage-1"
	usageTokenTTL = time.Minute
)

// UsageToken returns the token for the relay at host.
func (s *Signer) UsageToken(host string) string {
	return signName(s.key, usagePurpose, host, s.Now().Add(usageTokenTTL))
}

// VerifyUsage checks a token on the relay at host.
func VerifyUsage(key ed25519.PublicKey, token, host string, now time.Time) error {
	_, err := verifyName([]ed25519.PublicKey{key}, usagePurpose, token, host, now)
	return err
}

// LoadPublicKey reads the public half of the relay's signing key: public.jwk.
func LoadPublicKey(path string) (ed25519.PublicKey, error) {
	k, err := loadJWK(path)
	if err != nil {
		return nil, err
	}
	raw, err := base64.RawURLEncoding.DecodeString(k.X)
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil, fmt.Errorf("%s: no public key", path)
	}
	return raw, nil
}
