package pgtest

import "testing"

func TestPortInUse(t *testing.T) {
	for _, tc := range []struct {
		message string
		want    bool
	}{
		{"start postgres: already listening on port 33505", true},
		{`LOG:  could not bind IPv4 address "127.0.0.1": Address already in use`, true},
		{`LOG:  could not bind IPv4 address "127.0.0.1": Permission denied`, false},
		{"FATAL: could not create any TCP/IP sockets", false},
	} {
		if portInUse(tc.message) != tc.want {
			t.Errorf("portInUse(%q) want %t", tc.message, tc.want)
		}
	}
}
