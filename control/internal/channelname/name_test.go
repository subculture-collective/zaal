package channelname

import (
	"strings"
	"testing"
)

func TestValid(t *testing.T) {
	for _, tc := range []struct {
		name string
		want bool
	}{
		{"", false}, {"ab", false}, {"a0_", true}, {"___", true},
		{strings.Repeat("z", 25), true}, {strings.Repeat("z", 26), false},
		{"Abc", false}, {"ébc", false}, {"a-b", false}, {"abc\n", false}, {"abc.hang", false},
	} {
		if got := Valid(tc.name); got != tc.want {
			t.Errorf("Valid(%q) = %v, want %v", tc.name, got, tc.want)
		}
		if got := ValidBroadcast(tc.name + ".hang"); got != tc.want {
			t.Errorf("ValidBroadcast(%q) = %v, want %v", tc.name+".hang", got, tc.want)
		}
	}
}

func TestInvalidBroadcastSuffix(t *testing.T) {
	for _, value := range []string{"abc", "abcXhang", "abc.HANG", "abc.hang.hang", "abc.hang\n", "abc.hang/"} {
		if ValidBroadcast(value) {
			t.Errorf("accepted %q", value)
		}
	}
}
