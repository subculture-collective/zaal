package chat

import (
	"testing"

	dto "github.com/prometheus/client_model/go"
)

func TestCallLabels(t *testing.T) {
	value := func(method string) float64 {
		var metric dto.Metric
		if err := calls.WithLabelValues(method, "ok").Write(&metric); err != nil {
			t.Fatal(err)
		}
		return metric.GetCounter().GetValue()
	}
	for _, method := range []string{"chat:replay", "chat:user", "chat:audit", "chat:unknown"} {
		want := method
		if method == "chat:unknown" {
			want = "other"
		}
		before, other := value(want), value("other")
		countCall(method, "ok")
		if value(want) != before+1 {
			t.Errorf("%s: expected increment for %s, other delta %v", method, want, value("other")-other)
		}
	}
}
