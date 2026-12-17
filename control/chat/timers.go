package chat

import (
	"context"
	"time"
)

type timerRule struct {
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
