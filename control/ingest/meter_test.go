package ingest

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus/promhttp"
)

func TestMeter(t *testing.T) {
	var srt, rtmp float64
	protocol := "srt"
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = fmt.Fprintf(w, `# TYPE switchtv_ingest_srt_received_bytes_total counter
switchtv_ingest_srt_received_bytes_total{broadcast="alice.hang"} %f
# TYPE switchtv_ingest_rtmp_received_bytes_total counter
switchtv_ingest_rtmp_received_bytes_total{broadcast="alice.hang"} %f
# TYPE switchtv_ingest_last_admitted_timestamp_seconds gauge
switchtv_ingest_last_admitted_timestamp_seconds{broadcast="alice.hang",protocol="rtmp"} 100
switchtv_ingest_last_admitted_timestamp_seconds{broadcast="alice.hang",protocol=%q} 200
`, srt, rtmp, protocol)
	}))
	defer gateway.Close()

	now := time.Date(2026, 12, 5, 21, 0, 0, 0, time.UTC)
	m := NewMeter(gateway.URL)
	m.now = func() time.Time { return now }
	// next reads five seconds later, in which srtBytes and rtmpBytes more arrived.
	next := func(srtBytes, rtmpBytes float64) Bitrate {
		t.Helper()
		now, srt, rtmp = now.Add(5*time.Second), srt+srtBytes, rtmp+rtmpBytes
		if err := m.read(t.Context()); err != nil {
			t.Fatal(err)
		}
		return m.Bitrate("alice.hang")
	}
	check := func(got Bitrate, state string, kbps int) {
		t.Helper()
		if got != (Bitrate{state, kbps}) {
			t.Errorf("got %+v, want %s at %d", got, state, kbps)
		}
	}

	check(next(1, 0), BitrateUnknown, 0)
	check(next(2_000_000, 500_000), BitrateHealthy, 4000)
	check(next(0, 250_000), BitrateLow, 400)
	check(next(200, 0), BitrateNone, 0)
	protocol = "whip"
	check(next(0, 0), BitrateUnmeasured, 0)
	// Bytes that do arrive are reported, whatever was admitted last.
	check(next(1_000_000, 0), BitrateHealthy, 1600)
	check(m.Bitrate("bob.hang"), BitrateUnknown, 0)
	// The gateway restarted.
	srt, rtmp = 0, 0
	check(next(10, 0), BitrateUnknown, 0)
	check(next(1_000_000, 0), BitrateHealthy, 1600)
	now = now.Add(time.Minute)
	check(m.Bitrate("alice.hang"), BitrateUnknown, 0)
}

// The names Meter reads are the ones the gateway serves.
func TestMeterReadsGatewayMetrics(t *testing.T) {
	const broadcast = "meter.hang"
	zeroMetrics(broadcast)
	countCheck(broadcast, "srt", allowed)
	gateway := httptest.NewServer(promhttp.Handler())
	defer gateway.Close()
	now := time.Date(2026, 12, 5, 21, 0, 0, 0, time.UTC)
	m := NewMeter(gateway.URL)
	m.now = func() time.Time { return now }
	for _, add := range []float64{0, 3_000_000} {
		now = now.Add(5 * time.Second)
		srtBytes.WithLabelValues(broadcast).Add(add / 2)
		rtmpBytes.WithLabelValues(broadcast).Add(add / 2)
		if err := m.read(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if got := m.Bitrate(broadcast); got != (Bitrate{BitrateHealthy, 4800}) {
		t.Errorf("got %+v", got)
	}
}
