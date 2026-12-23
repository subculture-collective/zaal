package delivery

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Rotation times the token that all viewers of another vendor's relay share.
type Rotation struct {
	// Every is how long a token is handed out.
	Every time.Duration
	// Overlap is how long it still works after that. It must be longer than
	// session.MaxTTL, within which every player has come back for the next one.
	Overlap time.Duration
	// Life is when a token runs out by itself, should controld never revoke it.
	// What it exceeds Every and Overlap by is how long the vendor's API may be down.
	Life time.Duration
	// Check is the time between looks at what is due.
	Check time.Duration
}

var rotation = Rotation{Every: 24 * time.Hour, Overlap: 30 * time.Minute, Life: 72 * time.Hour, Check: 30 * time.Second}

// viewerToken is a token that can only subscribe.
type viewerToken struct {
	ID      string    `json:"id"`
	Secret  string    `json:"secret"`
	Created time.Time `json:"created"`
	Expires time.Time `json:"expires"`
}

// tokenAPI is a vendor's API for the tokens of one of its relays.
type tokenAPI interface {
	// Create makes a token that can only subscribe.
	Create(ctx context.Context, label string, expires time.Time) (id, secret string, err error)
	// List returns the IDs of the tokens with a label.
	List(ctx context.Context, label string) ([]string, error)
	// Revoke ends a token. One that is gone already is no error.
	Revoke(ctx context.Context, id string) error
}

type retiredToken struct {
	ID       string    `json:"id"`
	RevokeAt time.Time `json:"revoke_at"`
}

// tokenState is the state file. It holds a secret.
type tokenState struct {
	Current *viewerToken   `json:"current"`
	Retired []retiredToken `json:"retired"`
}

// viewerTokens rotates the viewer token of one relay.
type viewerTokens struct {
	relay string
	api   tokenAPI
	path  string

	mu    sync.RWMutex
	state tokenState // only run's goroutine writes it
	// Whether tokens this relay's state does not know have been revoked.
	reconciled bool
}

func newViewerTokens(r Relay) *viewerTokens {
	t := &viewerTokens{
		relay: r.ID,
		api:   &cloudflareTokens{url: r.ViewerTokens.CloudflareAPI, tokenFile: r.ViewerTokens.APITokenFile},
		path:  r.ViewerTokens.StateFile,
	}
	raw, err := os.ReadFile(t.path)
	if err == nil {
		err = json.Unmarshal(raw, &t.state)
	}
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		// Not the file's text. A new token takes the lost one's place.
		log.Printf("delivery: relay %s: cannot read the viewer token's state file, so it gets a new token", t.relay)
		t.state = tokenState{}
	}
	return t
}

// label marks the tokens that this relay's rotation made in the vendor's list, and
// so may revoke.
func (t *viewerTokens) label() string { return "zaal viewers " + t.relay }

// current is the token to hand out, or "" if none is good for long enough.
func (t *viewerTokens) current(r Rotation) string {
	t.mu.RLock()
	defer t.mu.RUnlock()
	if c := t.state.Current; c != nil && time.Until(c.Expires) > r.Overlap {
		return c.Secret
	}
	return ""
}

func (t *viewerTokens) run(ctx context.Context, r Rotation) {
	ticker := time.NewTicker(r.Check)
	defer ticker.Stop()
	logged := "" // an outage is one line, not one each time
	for {
		// The rest is still tried: an old token that cannot be revoked must not keep
		// viewers from the next one.
		failed := ""
		if err := errors.Join(t.reconcile(ctx), t.rotate(ctx, r), t.revoke(ctx)); err != nil && ctx.Err() == nil {
			failed = strings.ReplaceAll(err.Error(), "\n", "; ")
		}
		if failed != logged && failed != "" {
			log.Printf("delivery: relay %s: viewer tokens: %s", t.relay, failed)
		} else if failed != logged {
			log.Printf("delivery: relay %s: viewer tokens are rotated again", t.relay)
		}
		logged = failed
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// reconcile revokes, once after a start, the tokens that a lost state file or a crash
// left behind. A vendor allows only so many.
func (t *viewerTokens) reconcile(ctx context.Context) error {
	if t.reconciled {
		return nil
	}
	ids, err := t.api.List(ctx, t.label())
	if err != nil {
		return fmt.Errorf("list: %w", err)
	}
	for _, id := range ids {
		known := t.state.Current != nil && t.state.Current.ID == id ||
			slices.ContainsFunc(t.state.Retired, func(r retiredToken) bool { return r.ID == id })
		if known {
			continue
		}
		if err := t.api.Revoke(ctx, id); err != nil {
			return fmt.Errorf("revoke: %w", err)
		}
	}
	t.reconciled = true
	return nil
}

// rotate makes the next token when the current one has been handed out long enough.
func (t *viewerTokens) rotate(ctx context.Context, r Rotation) error {
	now := time.Now()
	old := t.state.Current
	if old != nil {
		relayTokenExpires.WithLabelValues(t.relay).Set(float64(old.Expires.Unix()))
		if now.Sub(old.Created) < r.Every {
			return nil
		}
	}
	next := viewerToken{Created: now, Expires: now.Add(r.Life)}
	var err error
	if next.ID, next.Secret, err = t.api.Create(ctx, t.label(), next.Expires); err != nil {
		return fmt.Errorf("create: %w", err)
	}
	state := tokenState{Current: &next, Retired: slices.Clone(t.state.Retired)}
	if old != nil {
		// Counted from when the new one is ready: the old one was handed out until now.
		state.Retired = append(state.Retired, retiredToken{ID: old.ID, RevokeAt: time.Now().Add(r.Overlap)})
	}
	relayTokenExpires.WithLabelValues(t.relay).Set(float64(next.Expires.Unix()))
	log.Printf("delivery: relay %s: viewers get a new token", t.relay)
	return t.save(state)
}

// revoke ends the tokens whose overlap is over.
func (t *viewerTokens) revoke(ctx context.Context) error {
	var errs []error
	left := slices.DeleteFunc(slices.Clone(t.state.Retired), func(r retiredToken) bool {
		if time.Now().Before(r.RevokeAt) {
			return false
		}
		if err := t.api.Revoke(ctx, r.ID); err != nil {
			errs = append(errs, fmt.Errorf("revoke: %w", err))
			return false
		}
		return true
	})
	if len(left) != len(t.state.Retired) {
		errs = append(errs, t.save(tokenState{Current: t.state.Current, Retired: left}))
	}
	return errors.Join(errs...)
}

// save takes a new state into use and writes it down. Without the file a restart
// makes a new token and revokes this one early, so the state counts even then.
func (t *viewerTokens) save(state tokenState) error {
	t.mu.Lock()
	t.state = state
	t.mu.Unlock()
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	// CreateTemp gives the file mode 0600.
	file, err := os.CreateTemp(filepath.Dir(t.path), ".viewer-tokens-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	_, err = file.Write(raw)
	if err = errors.Join(err, file.Close()); err != nil {
		return err
	}
	return os.Rename(file.Name(), t.path)
}
