// Package storesign signs the exact reviewed catalog and the hosted scripts.
// The dashboard needs only the public signature bundle, never the signing seed.
package storesign

import (
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"

	"github.com/CyL-Cly/wushang-panel/model"
)

type Bundle struct {
	PublicKey string
	Catalog   string
	Scripts   map[string]string
}

func Script(raw string) string {
	if raw == "" {
		return ""
	}
	script := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	if !strings.HasPrefix(script, "#!") {
		script = "#!/usr/bin/env bash\nset -euo pipefail\n" + script
	}
	if !strings.HasSuffix(script, "\n") {
		script += "\n"
	}
	return script
}

func Digest(script string) string {
	if script == "" {
		return ""
	}
	hash := sha256.Sum256([]byte(script))
	return hex.EncodeToString(hash[:])
}

func Sign(raw []byte, key ed25519.PrivateKey) (Bundle, error) {
	var catalog model.AppStoreCatalog
	if err := json.Unmarshal(raw, &catalog); err != nil {
		return Bundle{}, err
	}
	if catalog.SchemaVersion != 2 || catalog.Apps == nil {
		return Bundle{}, errors.New("expected schema v2 catalog")
	}
	b := Bundle{PublicKey: hex.EncodeToString(key.Public().(ed25519.PublicKey)), Scripts: map[string]string{}}
	for _, app := range catalog.Apps {
		script := Script(app.InstallCommand)
		if script == "" || app.InstallSHA256 != Digest(script) || app.UninstallSHA256 != Digest(Script(app.UninstallCommand)) || b.Scripts[app.ID] != "" {
			return Bundle{}, errors.New("invalid script digest or duplicate application")
		}
		b.Scripts[app.ID] = hex.EncodeToString(ed25519.Sign(key, []byte(script)))
	}
	b.Catalog = hex.EncodeToString(ed25519.Sign(key, raw))
	return b, nil
}

func (b Bundle) Verify(slug string, body []byte) (string, bool) {
	encoded := b.Catalog
	if slug != "" {
		encoded = b.Scripts[slug]
	}
	key, err := hex.DecodeString(b.PublicKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return "", false
	}
	sig, err := hex.DecodeString(encoded)
	return encoded, err == nil && ed25519.Verify(key, body, sig)
}
