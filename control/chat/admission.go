package chat

import "strings"

const botID = "bot-zaal"

// validateSend runs before a send consumes any rate limit.
func validateSend(channel, text string, from caller) (string, string, error) {
	stream, err := streamFor(channel)
	if err != nil {
		return "", "", err
	}
	if text, err = cleanText(text); err != nil {
		return "", "", err
	}
	if strings.Contains(text, "zaal_watch_") {
		return "", "", &refusal{codeBlocked, "keep private watch links out of chat"}
	}
	if from.id == "" {
		return "", "", &refusal{codeSignIn, "sign in to send messages"}
	}
	if from.ruleID == "" && (strings.EqualFold(from.name, "zaal") || from.id == botID || from.role == "bot") {
		return "", "", &refusal{codeForbidden, "reserved bot identity"}
	}
	return stream, text, nil
}

// checkSend runs after channel restrictions so their refusals take precedence.
func (b blocklist) checkSend(text string) error {
	if b.matches(text) {
		return &refusal{codeBlocked, "your message contains a blocked term"}
	}
	return nil
}
