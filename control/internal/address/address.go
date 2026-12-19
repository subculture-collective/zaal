// Package address verifies the HTTP front for private abuse investigations.
// Its zero value trusts nobody. Never use rate-limit fallbacks here.
package address

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/netip"
	"os"
	"strings"
)

type Verifier struct {
	peer       netip.Addr
	proxyToken []byte
	excluded   []netip.Prefix
	key        []byte
}

// FromEnv allows testing the proxy contract before opting in to storage.
// A configuration error leaves the entire feature disabled.
func FromEnv() (Verifier, error) {
	tokenText := os.Getenv("ADDRESS_PROXY_TOKEN")
	peer := os.Getenv("ADDRESS_PROXY_PEER")
	networks := os.Getenv("ADDRESS_EXCLUDE_CIDRS")
	record := os.Getenv("ADDRESS_RECORD")
	if peer == "" && networks == "" && tokenText == "" && (record == "" || record == "false") {
		return Verifier{}, nil
	}
	token, err := hex.DecodeString(tokenText)
	if err != nil || len(token) != 32 {
		return Verifier{}, errors.New("invalid ADDRESS_PROXY_TOKEN")
	}
	ip, err := netip.ParseAddr(peer)
	if err != nil || ip.Zone() != "" || ip.IsUnspecified() || ip.IsMulticast() {
		return Verifier{}, errors.New("invalid ADDRESS_PROXY_PEER")
	}
	v := Verifier{peer: ip.Unmap(), proxyToken: token}
	var ipv4, ipv6 bool
	for cidr := range strings.SplitSeq(networks, ",") {
		p, err := netip.ParsePrefix(strings.TrimSpace(cidr))
		if err != nil || p.Addr().Is4In6() || p != p.Masked() {
			return Verifier{}, errors.New("invalid ADDRESS_EXCLUDE_CIDRS")
		}
		v.excluded = append(v.excluded, p)
		ipv4 = ipv4 || p.Addr().Is4()
		ipv6 = ipv6 || p.Addr().Is6()
	}
	if !ipv4 || !ipv6 {
		return Verifier{}, errors.New("ADDRESS_EXCLUDE_CIDRS requires both IPv4 and IPv6 networks")
	}
	switch record {
	case "", "false":
	case "true":
		key, err := hex.DecodeString(os.Getenv("ADDRESS_MATCH_KEY"))
		if err != nil || len(key) != 32 || hmac.Equal(key, token) {
			return Verifier{}, errors.New("invalid or reused ADDRESS_MATCH_KEY")
		}
		v.key = key
	default:
		return Verifier{}, errors.New("invalid ADDRESS_RECORD")
	}
	return v, nil
}

// Reject non-public sources even if a front accidentally sends its fallback.
var globalIPv6 = netip.MustParsePrefix("2000::/3")

var special = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
	netip.MustParsePrefix("2001::/32"),
	netip.MustParsePrefix("2002::/16"),
}

func single(h http.Header, name string) string {
	values := h.Values(name)
	if len(values) != 1 {
		return ""
	}
	return values[0]
}

// Verified returns an invalid address unless the current request passed every front check.
func (v Verifier) Verified(r *http.Request) netip.Addr {
	var none netip.Addr
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil || peer.Addr().Unmap() != v.peer {
		return none
	}
	token := single(r.Header, "X-Zaal-Proxy-Token")
	if len(token) != 64 {
		return none
	}
	decoded, err := hex.DecodeString(token)
	if err != nil || !hmac.Equal(decoded, v.proxyToken) {
		return none
	}
	// The front must supply a single Cloudflare address and overwrite XFF.
	// Refuse alternative sources instead of choosing between claims.
	for _, name := range []string{"Forwarded", "X-Real-IP", "True-Client-IP", "CF-Connecting-IPv6", "CF-Pseudo-IPv4"} {
		if len(r.Header.Values(name)) != 0 {
			return none
		}
	}
	cf, err := netip.ParseAddr(single(r.Header, "CF-Connecting-IP"))
	if err != nil || cf.Zone() != "" {
		return none
	}
	ip := cf.Unmap()
	xff, err := netip.ParseAddr(single(r.Header, "X-Forwarded-For"))
	if err != nil || xff.Zone() != "" || xff.Unmap() != ip {
		return none
	}
	return v.exact(ip)
}

// Exact applies the same exclusions to a single administrative target.
func (v Verifier) Exact(raw string) netip.Addr {
	addr, err := netip.ParseAddr(raw)
	if err != nil || addr.Zone() != "" {
		return netip.Addr{}
	}
	return v.exact(addr.Unmap())
}

func (v Verifier) exact(ip netip.Addr) netip.Addr {
	var none netip.Addr
	if !v.peer.IsValid() || ip == v.peer || !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return none
	}
	if ip.Is6() && !globalIPv6.Contains(ip) {
		return none
	}
	for _, p := range special {
		if p.Contains(ip) {
			return none
		}
	}
	for _, p := range v.excluded {
		if p.Contains(ip) {
			return none
		}
	}
	return ip
}

// Reliable describes only this request's path. It does not identify a person.
func (v Verifier) Reliable(r *http.Request) bool { return v.Verified(r).IsValid() }

func (v Verifier) Recording() bool { return len(v.key) != 0 }

func (v Verifier) tag(r *http.Request) []byte {
	if !v.Recording() {
		return nil
	}
	ip := v.Verified(r)
	if !ip.IsValid() {
		return nil
	}
	mac := hmac.New(sha256.New, v.key)
	mac.Write(ip.AsSlice())
	return mac.Sum(nil)
}
