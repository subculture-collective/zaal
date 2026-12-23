package delivery

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

// The labels are the configured relay IDs, never anything a viewer sent.
var (
	relayHealthy = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "switchtv_relay_healthy",
		Help: "1 while the relay passes its health checks and gets new viewers.",
	}, []string{"relay"})
	relaySessions = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "switchtv_relay_sessions_total",
		Help: "Relay sessions handed out: new to the relay, or a renewal on it.",
	}, []string{"relay", "kind"})
)
