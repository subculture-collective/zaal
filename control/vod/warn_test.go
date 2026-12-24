package vod

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/subculture-collective/zaal/control/auth"
)

// outbox keeps what is sent, or fails with err.
type outbox struct {
	sent []auth.Message
	err  error
}

func (o *outbox) Send(_ context.Context, msg auth.Message) error {
	if o.err != nil {
		return o.err
	}
	o.sent = append(o.sent, msg)
	return nil
}

// newWarnTest is newManageTest with a confirmed address for the owner and an outbox.
func newWarnTest(t *testing.T) (*clipTest, *outbox) {
	t.Helper()
	ct := newManageTest(t)
	if _, err := ct.pool.Exec(context.Background(), "UPDATE users SET email_verified_at = now() WHERE id = $1", ct.owner); err != nil {
		t.Fatal(err)
	}
	box := &outbox{}
	ct.h.WithWarnings(box, "https://zaal.example/")
	return ct, box
}

// warnAt runs the daily job at a time and returns the emails it sent.
func (ct *clipTest) warnAt(t *testing.T, box *outbox, at time.Time) []auth.Message {
	t.Helper()
	ct.now, box.sent = at, nil
	if err := ct.h.Warn(context.Background()); err != nil {
		t.Fatal(err)
	}
	return box.sent
}

// record adds a recording of the owner's, last written at a time.
func (ct *clipTest) record(id string, at time.Time) {
	for key, data := range ct.m.objects {
		if rest, ok := strings.CutPrefix(key, "rec/alice.hang/"+rec+"/"); ok {
			copied := "rec/alice.hang/" + id + "/" + rest
			ct.m.objects[copied], ct.m.modified[copied] = data, at
		}
	}
}

func TestWarnsOnceBeforeARecordingGoes(t *testing.T) {
	ct, box := newWarnTest(t)
	goes := written.Add(30 * day)
	if sent := ct.warnAt(t, box, goes.Add(-warnAhead-time.Second)); len(sent) != 0 {
		t.Fatalf("too early: %+v", sent)
	}
	sent := ct.warnAt(t, box, goes.Add(-warnAhead))
	if len(sent) != 1 || sent[0].To != ct.address(t) || sent[0].Subject != "A recording goes soon from your Zaal channel" {
		t.Fatalf("sent %+v", sent)
	}
	for _, want := range []string{
		"deleted after 30 days",
		"deleted on " + goes.Format("2 January 2006"),
		"\n\nhttps://zaal.example/desk#recordings\n\n",
	} {
		if !strings.Contains(sent[0].Text, want) {
			t.Errorf("no %q in %s", want, sent[0].Text)
		}
	}
	if sent := ct.warnAt(t, box, goes.Add(-day)); len(sent) != 0 {
		t.Errorf("warned again: %+v", sent)
	}
}

func TestOneEmailNamesTheNextWeeksRecordings(t *testing.T) {
	ct, box := newWarnTest(t)
	ct.retention(t, `{"days":14}`)
	// One a day after the first, and one still being written, whose clock is wrong.
	names := []string{"20260102T000000Z", "20260103T000000Z", "20260104T000000Z", "20260105T000000Z", "20260106T000000Z",
		"20260107T000000Z", "20260108T000000Z", "20260109T000000Z", "20260110T000000Z"}
	for i, name := range names {
		ct.record(name, written.Add(time.Duration(i+1)*day))
	}
	ct.record("20000101T000000Z", written.Add(9*day))
	sent := ct.warnAt(t, box, written.Add(9*day))
	if len(sent) != 1 || !strings.HasPrefix(sent[0].Subject, "8 recordings go soon") || strings.Count(sent[0].Text, ": deleted on ") != 8 {
		t.Fatalf("sent %+v", sent)
	}
	// A week without another, though each day one more comes within reach.
	for i := 10; i < 17; i++ {
		if sent := ct.warnAt(t, box, written.Add(time.Duration(i)*day)); len(sent) != 0 {
			t.Fatalf("day %d: %+v", i, sent)
		}
	}
	if sent := ct.warnAt(t, box, written.Add(17*day)); len(sent) != 1 {
		t.Errorf("the next one: %+v", sent)
	}
}

func TestWarnsOnlyThoseItShould(t *testing.T) {
	soonGone := written.Add(28 * day)
	for name, change := range map[string]func(*testing.T, *clipTest){
		"emails off":      func(t *testing.T, ct *clipTest) { ct.retention(t, `{"warn":false}`) },
		"a viewer":        func(t *testing.T, ct *clipTest) { ct.update(t, "role = 'viewer'") },
		"not confirmed":   func(t *testing.T, ct *clipTest) { ct.update(t, "email_verified_at = NULL") },
		"already deleted": func(t *testing.T, ct *clipTest) { ct.status(t, "owner", "DELETE", recordingPath, "", 204) },
	} {
		t.Run(name, func(t *testing.T) {
			ct, box := newWarnTest(t)
			change(t, ct)
			if sent := ct.warnAt(t, box, soonGone); len(sent) != 0 {
				t.Errorf("sent %+v", sent)
			}
		})
	}
}

func TestAWarningThatFailedIsSentLater(t *testing.T) {
	ct, box := newWarnTest(t)
	ct.now, box.err = written.Add(28*day), errors.New("no mail")
	if err := ct.h.Warn(context.Background()); err == nil {
		t.Fatal("no error")
	}
	box.err = nil
	if sent := ct.warnAt(t, box, ct.now); len(sent) != 1 {
		t.Errorf("sent %+v", sent)
	}
}

func TestAHighlightedRecordingIsWarnedOfWhenThePlatformRemovesIt(t *testing.T) {
	ct, box := newWarnTest(t)
	ct.retention(t, `{"days":7}`)
	ct.highlight(t, 0, 5000, "Keep")
	if sent := ct.warnAt(t, box, written.Add(6*day)); len(sent) != 0 {
		t.Errorf("sent %+v", sent)
	}
	if sent := ct.warnAt(t, box, written.Add(28*day)); len(sent) != 1 {
		t.Errorf("sent %+v", sent)
	}
}

func TestSaysWhichRecordingsGoSoon(t *testing.T) {
	ct := newManageTest(t)
	ct.status(t, "owner", "PATCH", recordingPath, `{"title":"First night"}`, 204)
	ct.record("20260102T000000Z", written.Add(day))
	ct.now = written.Add(20 * day)
	if got := ct.retention(t, ""); !got.Warn || got.Soon == nil || len(got.Soon) != 0 {
		t.Errorf("on the 20th day: %+v", got)
	}
	ct.now = written.Add(23 * day)
	got := ct.retention(t, `{"warn":false}`)
	if got.Warn || got.Days != 30 || len(got.Soon) != 1 {
		t.Fatalf("on the 23rd day: %+v", got)
	}
	if s := got.Soon[0]; s.ID != rec || s.Title != "First night" || !s.At.Equal(written.Add(30*day)) || s.StartedAt == nil {
		t.Errorf("soon: %+v", s)
	}
	// Choosing a limit leaves the emails as they were, and the other way round.
	if got := ct.retention(t, `{"days":14}`); got.Warn || got.Days != 14 {
		t.Errorf("a new limit: %+v", got)
	}
	if got := ct.retention(t, `{"warn":true}`); !got.Warn || got.Days != 14 {
		t.Errorf("emails on: %+v", got)
	}
}

func (ct *clipTest) update(t *testing.T, set string) {
	t.Helper()
	if _, err := ct.pool.Exec(context.Background(), "UPDATE users SET "+set+" WHERE id = $1", ct.owner); err != nil {
		t.Fatal(err)
	}
}

func (ct *clipTest) address(t *testing.T) (email string) {
	t.Helper()
	if err := ct.pool.QueryRow(context.Background(), "SELECT email FROM users WHERE id = $1", ct.owner).Scan(&email); err != nil {
		t.Fatal(err)
	}
	return email
}
