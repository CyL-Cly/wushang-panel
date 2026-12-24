// Package storesign signs the exact reviewed catalog and the hosted scripts.
// The dashboard needs only the public signature bundle, never the signing seed.
package storesign

import (
	"crypto/ed25519"
	"crypto/mldsa"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"

	"github.com/CyL-Cly/wushang-panel/model"
)

// Every release carries two independent signatures over the same bytes: the
// classical Ed25519 one and an ML-DSA-65 (FIPS 204) post-quantum one. A
// verifier that requires both stays secure as long as either scheme holds, so a
// quantum computer that breaks Ed25519 is still not enough to forge a release.
var pqParams = mldsa.MLDSA65()

// PqSeedSize is the size of an ML-DSA private key seed.
const PqSeedSize = mldsa.PrivateKeySize

type Bundle struct {
	PublicKey   string
	PublicKeyPq string
	Catalog     string
	CatalogPq   string
	Scripts     map[string]string
	ScriptsPq   map[string]string
}

func Script(raw string) string {
	if raw == "" {
		return ""
	}
	script := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "")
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

// GeneratePqKey creates a fresh ML-DSA-65 signing key.
func GeneratePqKey() (*mldsa.PrivateKey, error) { return mldsa.GenerateKey(pqParams) }

// NewPqKeyFromSeed restores an ML-DSA-65 signing key from its seed.
func NewPqKeyFromSeed(seed []byte) (*mldsa.PrivateKey, error) { return mldsa.NewPrivateKey(pqParams, seed) }

func Sign(raw []byte, key ed25519.PrivateKey, pqKey *mldsa.PrivateKey) (Bundle, error) {
	if pqKey == nil {
		return Bundle{}, errors.New("post-quantum signing key required")
	}
	var catalog model.AppStoreCatalog
	if err := json.Unmarshal(raw, &catalog); err != nil {
		return Bundle{}, err
	}
	if catalog.SchemaVersion != 2 || catalog.Apps == nil {
		return Bundle{}, errors.New("expected schema v2 catalog")
	}
	b := Bundle{
		PublicKey:   hex.EncodeToString(key.Public().(ed25519.PublicKey)),
		PublicKeyPq: hex.EncodeToString(pqKey.PublicKey().Bytes()),
		Scripts:     map[string]string{},
		ScriptsPq:   map[string]string{},
	}
	for _, app := range catalog.Apps {
		script := Script(app.InstallCommand)
		if script == "" || app.InstallSHA256 != Digest(script) || app.UninstallSHA256 != Digest(Script(app.UninstallCommand)) || b.Scripts[app.ID] != "" {
			return Bundle{}, errors.New("invalid script digest or duplicate application")
		}
		pqSig, err := pqKey.SignDeterministic([]byte(script), nil)
		if err != nil {
			return Bundle{}, err
		}
		b.Scripts[app.ID] = hex.EncodeToString(ed25519.Sign(key, []byte(script)))
		b.ScriptsPq[app.ID] = hex.EncodeToString(pqSig)
	}
	pqCatalog, err := pqKey.SignDeterministic(raw, nil)
	if err != nil {
		return Bundle{}, err
	}
	b.Catalog = hex.EncodeToString(ed25519.Sign(key, raw))
	b.CatalogPq = hex.EncodeToString(pqCatalog)
	return b, nil
}

// Verify returns the classical and the post-quantum signature over body (the
// catalog when slug is empty, otherwise one hosted script). It only succeeds
// when both halves verify: a release without a valid ML-DSA signature is never
// served.
func (b Bundle) Verify(slug string, body []byte) (classical string, pq string, ok bool) {
	encoded, encodedPq := b.Catalog, b.CatalogPq
	if slug != "" {
		encoded, encodedPq = b.Scripts[slug], b.ScriptsPq[slug]
	}
	key, err := hex.DecodeString(b.PublicKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return "", "", false
	}
	sig, err := hex.DecodeString(encoded)
	if err != nil || !ed25519.Verify(key, body, sig) {
		return "", "", false
	}
	pqPub, err := hex.DecodeString(b.PublicKeyPq)
	if err != nil {
		return "", "", false
	}
	pk, err := mldsa.NewPublicKey(pqParams, pqPub)
	if err != nil {
		return "", "", false
	}
	pqSig, err := hex.DecodeString(encodedPq)
	if err != nil || mldsa.Verify(pk, body, pqSig, nil) != nil {
		return "", "", false
	}
	return encoded, encodedPq, true
}
