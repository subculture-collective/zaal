package forward

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"os/exec"
	"strings"

	"github.com/subculture-collective/zaal/control/delivery"
)

// publish runs one switch-tv-forward process until it ends or ctx does, and calls
// published once the relay has the broadcast on offer.
func (s *Supervisor) publish(ctx context.Context, relay delivery.Relay, broadcast string, published func()) error {
	env, err := s.environment(relay, broadcast)
	if err != nil {
		return err
	}
	cmd := exec.CommandContext(ctx, s.Bin, broadcast)
	cmd.Env = env
	var complaint tail
	cmd.Stderr = &complaint
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	// The process withdraws its broadcast and ends when this closes, which it also does
	// if we are killed.
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	cmd.Cancel = stdin.Close
	cmd.WaitDelay = stopTimeout
	if err := cmd.Start(); err != nil {
		return err
	}
	lines := bufio.NewScanner(stdout)
	for lines.Scan() {
		if lines.Text() == "published" {
			published()
		}
	}
	if err := cmd.Wait(); err != nil {
		if text := complaint.String(); text != "" {
			return fmt.Errorf("%w: %s", err, text)
		}
		return err
	}
	return errors.New("the broadcast ended")
}

// tail keeps the last of what a process writes to its standard error.
type tail struct{ bytes.Buffer }

func (t *tail) Write(p []byte) (int, error) {
	n, err := t.Buffer.Write(p)
	t.Next(t.Len() - 1000)
	return n, err
}

func (t *tail) String() string { return strings.Join(strings.Fields(t.Buffer.String()), " ") }
