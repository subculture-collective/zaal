package auth

// TOTPCode lets the external tests act as an authenticator app.
var TOTPCode = totpCode

// Check lets the external tests try host names.
func (c IngestConfig) Check() error { return c.check() }
