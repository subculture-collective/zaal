package chat

func (d *channelTools) editQuote(r toolRequest) error {
	if r.Action == "removeQuote" {
		delete(d.Quotes, r.Name)
		return nil
	}
	if _, ok := d.Quotes[r.Name]; !ok && len(d.Quotes) >= 50 {
		return &refusal{codeBadRequest, "limit of 50 quotes"}
	}
	text, err := cleanText(r.Text)
	if err != nil {
		return err
	}
	d.Quotes[r.Name] = text
	return nil
}
