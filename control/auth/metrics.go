package auth

import (
	"net/http"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promauto"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// Only operation and HTTP status are labels. A 202 counts a request, not delivery.
var signupRequests = promauto.NewCounterVec(prometheus.CounterOpts{
	Name: "switchtv_signup_requests_total",
	Help: "Viewer registration and email verification requests by HTTP status.",
}, []string{"operation", "code"})

func countSignup(operation string, handler http.HandlerFunc) http.Handler {
	return promhttp.InstrumentHandlerCounter(signupRequests.MustCurryWith(prometheus.Labels{"operation": operation}), handler)
}
