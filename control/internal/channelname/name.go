// Package channelname validates canonical channel names and their broadcasts.
package channelname

import (
	"regexp"
	"strings"
)

var pattern = regexp.MustCompile(`^[a-z0-9_]{3,25}$`)

// Valid reports whether name is a lowercase channel name.
func Valid(name string) bool { return pattern.MatchString(name) }

// ValidBroadcast checks the exact broadcast form produced by auth.Broadcast.
func ValidBroadcast(broadcast string) bool {
	name, ok := strings.CutSuffix(broadcast, ".hang")
	return ok && Valid(name)
}
