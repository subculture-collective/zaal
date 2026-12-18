package chat

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/nats-io/nats.go/jetstream"
)

type timerRule struct {
	Zone     string    `json:"zone,omitempty"`
	Weekly   bool      `json:"weekly,omitempty"`
	Text     string    `json:"text"`
	Seconds  int       `json:"seconds"`
	Minimum  int       `json:"minimum"`
	Activity int       `json:"activity"`
	Due      time.Time `json:"due"`
}

func (d *channelTools) editTimer(r toolRequest, now time.Time) error {
	if r.Action == "removeTimer" {
		delete(d.Timers, r.Name)
		return nil
	}
	if _, ok := d.Timers[r.Name]; !ok && len(d.Timers) >= 10 {
		return &refusal{codeBadRequest, "limit of 10 timers"}
	}
	if r.Action == "once" || r.Action == "weekly" {
		loc, err := time.LoadLocation(r.Zone)
		if err != nil || r.Zone == "" || r.Zone == "Local" {
			return &refusal{codeBadRequest, "choose an IANA time zone such as America/Chicago"}
		}
		due, err := time.ParseInLocation(localMinute, r.Local, loc)
		if err != nil || due.Format(localMinute) != r.Local || !due.After(now) {
			return &refusal{codeBadRequest, "choose a valid future local time"}
		}
		text, err := cleanText(r.Text)
		if err != nil {
			return err
		}
		d.Timers[r.Name] = timerRule{Text: text, Zone: r.Zone, Weekly: r.Action == "weekly", Due: due}
		return nil
	}
	if r.Seconds < 1 || r.Seconds > 86400 || r.Minimum < 1 || r.Minimum > 10000 {
		return &refusal{codeBadRequest, "use 1–86400 seconds and 1–10000 messages"}
	}
	text, err := cleanText(r.Text)
	if err != nil {
		return err
	}
	d.Timers[r.Name] = timerRule{Text: text, Seconds: r.Seconds, Minimum: r.Minimum, Due: now.Add(time.Duration(r.Seconds) * time.Second)}
	return nil
}

// A human message can release the oldest eligible timer. Reserve the channel
// slot before sending so concurrent messages cannot trigger duplicate posts.
func (d *channelTools) activity(now time.Time) (string, bool) {
	chosen := ""
	changed := false
	for name, t := range d.Timers {
		if t.Zone != "" {
			continue
		}
		if t.Activity < t.Minimum {
			t.Activity++
			d.Timers[name] = t
			changed = true
		}
		if t.Activity < t.Minimum || now.Before(t.Due) || now.Sub(d.LastTimer) < time.Minute {
			continue
		}
		if chosen == "" || t.Due.Before(d.Timers[chosen].Due) {
			chosen = name
		}
	}
	if chosen != "" {
		t := d.Timers[chosen]
		t.Activity = 0
		t.Due = now.Add(time.Duration(t.Seconds) * time.Second)
		d.Timers[chosen] = t
		d.LastTimer = now
		changed = true
	}
	return chosen, changed
}
func (s *Service) timerActivity(ctx context.Context, stream string, now time.Time) error {
	var name string
	d, err := s.changeTools(ctx, stream, func(d *channelTools) (bool, error) {
		var changed bool
		name, changed = d.activity(now)
		return changed, nil
	})
	if err == nil && name != "" {
		_, err = s.SendAutomation(ctx, channelPrefix+stream, "timer-"+name, d.Timers[name].Text)
	}
	return err
}

const localMinute = "2006-01-02T15:04"

// Reserve one scheduled post per room. Skip missed weeks and nonexistent
// local times without shifting the next week's wall clock.
func (d *channelTools) scheduled(now time.Time) (string, string, error) {
	if now.Sub(d.LastTimer) < time.Minute {
		return "", "", nil
	}
	name := ""
	for k, t := range d.Timers {
		if t.Zone != "" && !t.Due.After(now) && (name == "" || t.Due.Before(d.Timers[name].Due)) {
			name = k
		}
	}
	if name == "" {
		return "", "", nil
	}
	t := d.Timers[name]
	if t.Weekly {
		loc, err := time.LoadLocation(t.Zone)
		if err != nil {
			return "", "", err
		}
		first := t.Due.In(loc)
		for days := 7; ; days += 7 {
			next := first.AddDate(0, 0, days)
			if next.After(now) && next.Hour() == first.Hour() && next.Minute() == first.Minute() && next.Weekday() == first.Weekday() {
				t.Due = next
				break
			}
		}
		d.Timers[name] = t
	} else {
		delete(d.Timers, name)
	}
	d.LastTimer = now
	return name, t.Text, nil
}

// RunDueTimers checks the current tools snapshot even in quiet rooms.
// A concurrent edit or another chatd winning the revision defers to the next tick.
func (s *Service) RunDueTimers(ctx context.Context, now time.Time) error {
	watch, err := s.state.WatchFiltered(ctx, []string{"tools.>"}, jetstream.IgnoreDeletes())
	if err != nil {
		return err
	}
	defer func() { _ = watch.Stop() }()
	var failures error
	for {
		select {
		case <-ctx.Done():
			return errors.Join(failures, ctx.Err())
		case e := <-watch.Updates():
			if e == nil {
				return failures
			}
			if err := s.postScheduled(ctx, e, now); err != nil {
				failures = errors.Join(failures, err)
			}
		}
	}
}

func (s *Service) postScheduled(ctx context.Context, e jetstream.KeyValueEntry, now time.Time) error {
	var d channelTools
	if err := json.Unmarshal(e.Value(), &d); err != nil {
		return err
	}
	name, text, err := d.scheduled(now)
	if err != nil || name == "" {
		return err
	}
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	if _, err = s.state.Update(ctx, e.Key(), raw, e.Revision()); errors.Is(err, jetstream.ErrKeyExists) {
		return nil
	} else if err != nil {
		return err
	}
	_, err = s.SendAutomation(ctx, channelPrefix+strings.TrimPrefix(e.Key(), "tools."), "timer-"+name, text)
	return err
}
