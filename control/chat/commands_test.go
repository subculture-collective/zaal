package chat

import (
	"strings"
	"testing"
)

func TestCommandExpansion(t *testing.T) {
	c := commands{"?", "hi $(user): $(query) / $(2) $(9)\necho $(query)$(query)"}
	for input, want := range map[string]string{
		"?hi one $(user)": "Sam: one $(user) / $(user)",
		"!hi one":         "", "?higher": "", "?hi": "Sam:  /",
		"?echo " + strings.Repeat("界", 251): "",
		"?hi " + strings.Repeat("a", 497):   "",
	} {
		_, got := c.expand("Sam", input)
		if got != want {
			t.Errorf("%q: got %q, want %q", input, got, want)
		}
	}
	for _, line := range []string{"hi $(query$(1))", "hi $(api)", "hi one\nhi two", "hi", "hi " + strings.Repeat("a", 501), strings.Repeat("\n", 8193)} {
		if _, err := (commands{"!", line}).parse(); err == nil {
			t.Error("accepted invalid command")
		}
	}
}
