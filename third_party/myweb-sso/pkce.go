package sso

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
)

// PKCE holds a Proof Key for Code Exchange pair (RFC 7636, S256 method).
type PKCE struct {
	Verifier  string
	Challenge string // base64url raw SHA256 of the verifier, no padding
	Method    string // always "S256"
}

// verifierChars is the RFC 7636 unreserved charset for verifiers.
const verifierChars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"

// NewPKCE generates a fresh 32-byte verifier (43 base64url chars) and its
// S256 challenge. The verifier charset is a subset of RFC 7636 unreserved.
func NewPKCE() (*PKCE, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return nil, fmt.Errorf("sso: pkce: %w", err)
	}
	verifier := base64.RawURLEncoding.EncodeToString(buf)
	sum := sha256.Sum256([]byte(verifier))
	return &PKCE{
		Verifier:  verifier,
		Challenge: base64.RawURLEncoding.EncodeToString(sum[:]),
		Method:    "S256",
	}, nil
}

// validateVerifier enforces the RFC 7636 verifier charset (43-128 chars).
func validateVerifier(v string) error {
	if n := len(v); n < 43 || n > 128 {
		return fmt.Errorf("sso: pkce verifier length %d out of range [43,128]", n)
	}
	for i := 0; i < len(v); i++ {
		c := v[i]
		ok := (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
			c == '-' || c == '.' || c == '_' || c == '~'
		if !ok {
			return fmt.Errorf("sso: pkce verifier contains invalid byte %q at position %d", c, i)
		}
	}
	return nil
}
