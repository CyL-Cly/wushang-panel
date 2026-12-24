package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"os"
	"testing"

	"github.com/CyL-Cly/wushang-panel/pkg/storesign"
)

func TestInitAddsPQWithoutRotatingExistingEd25519(t *testing.T) {
	t.Chdir(t.TempDir())
	if err := os.Mkdir(".signature", 0700); err != nil {
		t.Fatal(err)
	}
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	originalSeed := []byte(hex.EncodeToString(key.Seed()))
	originalPub := []byte(hex.EncodeToString(pub))
	if err := os.WriteFile(seedPath, originalSeed, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(".signature/app-store.pub", originalPub, 0644); err != nil {
		t.Fatal(err)
	}

	initKeys()
	pqSeed, err := os.ReadFile(pqSeedPath)
	if err != nil {
		t.Fatal(err)
	}
	pqPub, err := os.ReadFile(".signature/app-store.pub.pq")
	if err != nil {
		t.Fatal(err)
	}
	seed, err := hex.DecodeString(string(pqSeed))
	if err != nil {
		t.Fatal(err)
	}
	pqKey, err := storesign.NewPqKeyFromSeed(seed)
	if err != nil {
		t.Fatal(err)
	}
	if string(pqPub) != hex.EncodeToString(pqKey.PublicKey().Bytes()) || len(pqPub) != 3904 {
		t.Fatal("ML-DSA-65 public key does not match seed")
	}
	initKeys()
	for path, expected := range map[string][]byte{seedPath: originalSeed, ".signature/app-store.pub": originalPub, pqSeedPath: pqSeed, ".signature/app-store.pub.pq": pqPub} {
		actual, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(actual, expected) {
			t.Fatalf("existing key changed: %s", path)
		}
	}
}
