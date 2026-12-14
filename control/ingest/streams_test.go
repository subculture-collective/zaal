package ingest

import (
	"reflect"
	"strings"
	"testing"
)

func TestParseStreams(t *testing.T) {
	got, err := ParseStreams(`patrick__eff.hang:4710:4711:4712:4713  bob.hang:4720:4721  carol.hang:4730:4731::4733`)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]Slot{
		"patrick__eff.hang": {Broadcast: "patrick__eff.hang", SRT: 4710, WHIP: 4711, RTMP: 4712, Mix: 4713},
		"bob.hang":          {Broadcast: "bob.hang", SRT: 4720, WHIP: 4721},
		"carol.hang":        {Broadcast: "carol.hang", SRT: 4730, WHIP: 4731, Mix: 4733},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("slots = %+v, want %+v", got, want)
	}

	if none, err := ParseStreams(" "); err != nil || len(none) != 0 {
		t.Errorf("empty list = %v, %v; want none", none, err)
	}

	for spec, wantErr := range map[string]string{
		"alice.hang":                                "want <name>.hang",
		"alice.hang:4710":                           "want <name>.hang",
		"alice.hang:4710:4711:4712:1:2":             "want <name>.hang",
		":4710:4711":                                "want <name>.hang",
		"alice.hang:4710:":                          "required",
		"alice.hang::4711":                          "required",
		"alice.hang:4710:x":                         "not a port",
		"alice.hang:4710:70000":                     "not a port",
		"alice.hang:4710:4711 alice.hang:4720:4721": "listed twice",
	} {
		if _, err := ParseStreams(spec); err == nil || !strings.Contains(err.Error(), wantErr) {
			t.Errorf("ParseStreams(%q) = %v, want an error with %q", spec, err, wantErr)
		}
	}
}
