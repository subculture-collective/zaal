package forward

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
)

// The labels are the configured relay IDs.
var (
	broadcastsPublished = promauto.NewGaugeVec(prometheus.GaugeOpts{
		Name: "switchtv_forward_broadcasts",
		Help: "Broadcasts on offer at another vendor's relay.",
	}, []string{"relay"})
	processStarts = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "switchtv_forward_starts_total",
		Help: "Publisher processes started for the relay.",
	}, []string{"relay"})
	processFailures = promauto.NewCounterVec(prometheus.CounterOpts{
		Name: "switchtv_forward_failures_total",
		Help: "Publisher processes that ended while their stream was still live and public.",
	}, []string{"relay"})
)
