package ingest

import (
	"context"
	"fmt"
	"net/http"
	"sync"
	"time"

	dto "github.com/prometheus/client_model/go"
	"github.com/prometheus/common/expfmt"
	"github.com/prometheus/common/model"
)

// What the gateway is receiving for a broadcast.
const (
	BitrateHealthy = "healthy"
	// Arriving, but too little for a clear picture.
	BitrateLow = "low"
	// No more than what keeps a connection open.
	BitrateNone = "none"
	// The streamer publishes over WHIP, whose media goes straight to the listener.
	BitrateUnmeasured = "unmeasured"
	// The gateway's counters could not be read, or are not read yet.
	BitrateUnknown = "unknown"
)

const (
	// How often the gateway's counters are read, and so the span a bitrate is measured over.
	meterEvery = 5 * time.Second
	// A reading older than this says nothing about now.
	meterStale = 3 * meterEvery
	// SRT keepalives and acknowledgements come to less than this.
	noneKbps = 10
	// A 480p picture at 30 frames a second needs about this much.
	lowKbps = 1000
)

// Bitrate is what the gateway received for a broadcast over the last few seconds.
type Bitrate struct {
	State string `json:"state"`
	// Zero unless State is healthy or low.
	Kbps int `json:"kbps"`
}

// Meter measures each broadcast's ingest bitrate from the byte counters ingestd
// serves to Prometheus on a loopback address (services/ingest/README.md).
type Meter struct {
	url string
	now func() time.Time

	mu         sync.Mutex
	broadcasts map[string]meterReading
}

type meterReading struct {
	at, before       time.Time
	bytes, lastBytes float64
	// The last key accepted was a WHIP offer.
	whip bool
}

// NewMeter reads the counters at url, such as http://127.0.0.1:9103/metrics. With
// an empty url every bitrate is unknown.
func NewMeter(url string) *Meter {
	return &Meter{url: url, now: time.Now, broadcasts: map[string]meterReading{}}
}

// Run reads the counters until ctx is done.
func (m *Meter) Run(ctx context.Context) {
	if m.url == "" {
		return
	}
	tick := time.NewTicker(meterEvery)
	defer tick.Stop()
	failing := false
	for {
		err := m.read(ctx)
		// Once per outage, not every reading.
		if err != nil && !failing {
			logf("ingest meter: %v", err)
		} else if err == nil && failing {
			logf("ingest meter: reading the gateway again")
		}
		failing = err != nil
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

func (m *Meter) read(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, meterEvery)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, m.url, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", string(expfmt.NewFormat(expfmt.TypeTextPlain)))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("gateway metrics: %s", resp.Status)
	}
	parser := expfmt.NewTextParser(model.UTF8Validation)
	families, err := parser.TextToMetricFamilies(resp.Body)
	if err != nil {
		return fmt.Errorf("gateway metrics: %w", err)
	}

	total := map[string]float64{}
	for _, name := range []string{"switchtv_ingest_srt_received_bytes_total", "switchtv_ingest_rtmp_received_bytes_total"} {
		for _, metric := range families[name].GetMetric() {
			total[label(metric, "broadcast")] += metric.GetCounter().GetValue()
		}
	}
	admitted, whip := map[string]float64{}, map[string]bool{}
	for _, metric := range families["switchtv_ingest_last_admitted_timestamp_seconds"].GetMetric() {
		broadcast, at := label(metric, "broadcast"), metric.GetGauge().GetValue()
		if at > admitted[broadcast] {
			admitted[broadcast], whip[broadcast] = at, label(metric, "protocol") == "whip"
		}
	}

	now := m.now()
	m.mu.Lock()
	defer m.mu.Unlock()
	next := map[string]meterReading{}
	for broadcast, bytes := range total {
		last := m.broadcasts[broadcast]
		next[broadcast] = meterReading{at: now, bytes: bytes, before: last.at, lastBytes: last.bytes, whip: whip[broadcast]}
	}
	m.broadcasts = next
	return nil
}

// Bitrate returns what the gateway is receiving for a broadcast.
func (m *Meter) Bitrate(broadcast string) Bitrate {
	m.mu.Lock()
	r, ok := m.broadcasts[broadcast]
	m.mu.Unlock()
	span := r.at.Sub(r.before)
	// A counter that went down means the gateway restarted between the readings.
	if !ok || r.before.IsZero() || span <= 0 || span > meterStale || m.now().Sub(r.at) > meterStale || r.bytes < r.lastBytes {
		return Bitrate{State: BitrateUnknown}
	}
	kbps := int((r.bytes - r.lastBytes) * 8 / 1000 / span.Seconds())
	switch {
	case kbps >= lowKbps:
		return Bitrate{State: BitrateHealthy, Kbps: kbps}
	case kbps >= noneKbps:
		return Bitrate{State: BitrateLow, Kbps: kbps}
	case r.whip:
		return Bitrate{State: BitrateUnmeasured}
	}
	return Bitrate{State: BitrateNone}
}

func label(metric *dto.Metric, name string) string {
	for _, pair := range metric.GetLabel() {
		if pair.GetName() == name {
			return pair.GetValue()
		}
	}
	return ""
}
