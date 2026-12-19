package cliproom

import (
	"context"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/deck/extract"
)

// The length comes from the recording the link names, whichever form the link has.
func TestRecordingCardReadsBothAddresses(t *testing.T) {
	reader, err := extract.New(nil, "https://zaal.example", "")
	if err != nil {
		t.Fatal(err)
	}
	const id = "20261205T211135.123456Z"
	for _, link := range []string{
		"https://zaal.example/watch/alice/recordings/" + id + "?t=6",
		"https://zaal.example/?broadcast=alice.hang&recording=" + id + "&t=6",
	} {
		info := loadCard(t.Context(), reader, func(_ context.Context, broadcast, recording string) time.Duration {
			if broadcast != "alice.hang" || recording != id {
				t.Errorf("%s: asked for %q, %q", link, broadcast, recording)
			}
			return 90 * time.Second
		}, link)
		if info.Seconds != 90 {
			t.Errorf("%s: %d seconds", link, info.Seconds)
		}
	}
}
