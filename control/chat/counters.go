package chat

import "strconv"

func (d *channelTools) editCounter(r toolRequest) error {
	value, ok := d.Counters[r.Name]
	switch r.Action {
	case "removeCounter":
		delete(d.Counters, r.Name)
	case "increment":
		if !ok {
			return &refusal{codeNotFound, "counter no longer exists"}
		}
		d.Counters[r.Name] = value + 1
	default:
		if !ok && len(d.Counters) >= 50 {
			return &refusal{codeBadRequest, "limit of 50 counters"}
		}
		d.Counters[r.Name] = 0
	}
	return nil
}
func (d *channelTools) counterText(name string) string {
	if n, ok := d.Counters[name]; ok {
		return name + ": " + strconv.Itoa(n)
	}
	return ""
}
