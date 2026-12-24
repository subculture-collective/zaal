package delivery

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

// The labels are the configured relay and CDN IDs, never anything a viewer sent.
var (
	relayHealthy = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "switchtv_relay_healthy",
		Help: "1 while the relay passes its health checks and gets new viewers.",
	}, []string{"relay"})
	relaySessions = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "switchtv_relay_sessions_total",
		Help: "Relay sessions handed out: new to the relay, slow to it from a relay that stuttered, a renewal on it, or full when the viewer was told to start on LL-HLS.",
	}, []string{"relay", "kind"})
	relayFull = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "switchtv_relay_full",
		Help: "1 while the relay is at its capacity. Only for relays that have one.",
	}, []string{"relay"})
	relayLoad = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "switchtv_relay_load_ratio",
		Help: "Share of the relay's capacity in use, 1 when full. Absent while the relay cannot be read.",
	}, []string{"relay"})
	relayTokenExpires = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "switchtv_relay_viewer_token_expires_timestamp_seconds",
		Help: "When the token handed to viewers of another vendor's relay runs out.",
	}, []string{"relay"})
	cdnHealthy = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "switchtv_cdn_healthy",
		Help: "1 while the CDN's error rate is low enough for it to get new viewers.",
	}, []string{"cdn"})
	cdnErrors = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "switchtv_cdn_check_error_ratio",
		Help: "Share of the check requests through the CDN that failed in the last 30 s, 0 to 1.",
	}, []string{"cdn"})
	cdnChecks = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "switchtv_cdn_check_requests_total",
		Help: "Check requests through the CDN: ok, error, or offline when no CDN has the check stream.",
	}, []string{"cdn", "result"})
	cdnSessions = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "switchtv_cdn_sessions_total",
		Help: "LL-HLS addresses handed out: new to the CDN, or a renewal on it.",
	}, []string{"cdn", "kind"})
)
