package crowd

import (
	"encoding/json"
	"fmt"
	"io"
	"os/exec"
	"time"
)

// Request is one line to a chatcrowd process.
type Request struct {
	Open     *Options `json:"open,omitempty"`
	OffsetNS *int64   `json:"offset_ns,omitempty"`
	Start    bool     `json:"start,omitempty"`
	Report   bool     `json:"report,omitempty"`
}

// Reply is its answer.
type Reply struct {
	// NowNS is the process's clock when it had the request, in Unix nanoseconds.
	NowNS  int64   `json:"now_ns"`
	Joined int     `json:"joined"`
	Report *Report `json:"report,omitempty"`
}

// Process is a crowd in a chatcrowd process, on this machine or another.
type Process struct {
	cmd *exec.Cmd
	in  io.WriteCloser
	out *json.Decoder
}

// Launch starts cmd, which runs chatcrowd, and opens the crowd in it.
func Launch(cmd *exec.Cmd, options Options) (*Process, error) {
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	p := &Process{cmd: cmd, in: in, out: json.NewDecoder(out)}
	if _, err := p.Ask(Request{Open: &options}); err != nil {
		p.Close()
		return nil, err
	}
	return p, nil
}

// Ask sends a request and waits for the answer.
func (p *Process) Ask(request Request) (Reply, error) {
	var reply Reply
	if err := json.NewEncoder(p.in).Encode(request); err != nil {
		return reply, fmt.Errorf("chatcrowd: %w", err)
	}
	if err := p.out.Decode(&reply); err != nil {
		return reply, fmt.Errorf("chatcrowd: %w", err)
	}
	return reply, nil
}

// SetClock tells the crowd how far its clock is off, from the quickest of several round trips.
// The error is at most half of that round trip, which it returns.
func (p *Process) SetClock() (time.Duration, error) {
	shortest, offset := time.Hour, int64(0)
	for range 20 {
		asked := time.Now()
		reply, err := p.Ask(Request{})
		if err != nil {
			return 0, err
		}
		if took := time.Since(asked); took < shortest {
			shortest, offset = took, asked.Add(took/2).UnixNano()-reply.NowNS
		}
	}
	_, err := p.Ask(Request{OffsetNS: &offset})
	return shortest / 2, err
}

// Close ends the process.
func (p *Process) Close() {
	_ = p.in.Close()
	done := make(chan struct{})
	go func() { _ = p.cmd.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		_ = p.cmd.Process.Kill()
		<-done
	}
}
