// Command chatcrowd is the load test's viewers, as a process of its own so that they can also run
// on another machine and so that their cost is not counted as the chat service's. TestLoad starts
// it, here or over SSH, and writes one JSON request a line to it; each gets one line back. It ends
// when its input does. See deploy/chat/README.md.
package main

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"os"
	"time"

	"github.com/subculture-collective/zaal/control/chat/internal/crowd"
)

func main() {
	in, out := json.NewDecoder(os.Stdin), json.NewEncoder(os.Stdout)
	var viewers *crowd.Crowd
	for {
		var ask crowd.Request
		if err := in.Decode(&ask); errors.Is(err, io.EOF) {
			return
		} else if err != nil {
			log.Fatal(err)
		}
		reply := crowd.Reply{NowNS: time.Now().UnixNano()}
		if ask.Open != nil {
			var err error
			if viewers, err = crowd.Open(*ask.Open); err != nil {
				log.Fatal(err)
			}
		}
		if viewers != nil {
			if ask.OffsetNS != nil {
				viewers.SetOffset(time.Duration(*ask.OffsetNS))
			}
			if ask.Start {
				viewers.Start()
			}
			if ask.Report {
				report := viewers.Report()
				reply.Report = &report
			}
			reply.Joined = viewers.Joined()
		}
		if err := out.Encode(reply); err != nil {
			log.Fatal(err)
		}
	}
}
