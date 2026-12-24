// Run only on the offline signing machine from the project root.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log"
	"os"
	"strings"

	"github.com/CyL-Cly/wushang-panel/pkg/storesign"
)

const (
	seedPath   = ".signature/app-store.seed"
	pqSeedPath = ".signature/app-store-pq.seed"
)

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func writeSeed(path string, seed []byte) {
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	must(err)
	_, err = f.WriteString(hex.EncodeToString(seed))
	must(err)
	must(f.Close())
}

func readSeed(path string, size int) []byte {
	text, err := os.ReadFile(path)
	must(err)
	seed, err := hex.DecodeString(strings.TrimSpace(string(text)))
	must(err)
	if len(seed) != size {
		log.Fatalf("invalid signing seed in %s", path)
	}
	return seed
}

// seedForInit never rotates an existing signing identity. A public key with
// no matching seed is a recovery situation, not permission to replace it.
func seedForInit(path, pubPath string, size int, generate func() []byte) []byte {
	if _, err := os.Stat(path); err == nil {
		return readSeed(path, size)
	} else if !os.IsNotExist(err) {
		must(err)
	}
	if _, err := os.Stat(pubPath); err == nil {
		log.Fatalf("public key exists without its signing seed: %s; restore the original seed", pubPath)
	} else if !os.IsNotExist(err) {
		must(err)
	}
	seed := generate()
	writeSeed(path, seed)
	return seed
}

func ensurePublic(path string, pub []byte) {
	encoded := hex.EncodeToString(pub)
	if existing, err := os.ReadFile(path); err == nil {
		if strings.TrimSpace(string(existing)) != encoded {
			log.Fatalf("public key does not match signing seed: %s", path)
		}
		return
	} else if !os.IsNotExist(err) {
		must(err)
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	must(err)
	_, err = f.WriteString(encoded)
	must(err)
	must(f.Close())
}

// initKeys is also the upgrade path for an existing Ed25519-only signing
// directory. It adds the missing PQ key without changing the classic key.
func initKeys() {
	must(os.MkdirAll(".signature", 0700))
	const pubPath = ".signature/app-store.pub"
	const pqPubPath = ".signature/app-store.pub.pq"
	seed := seedForInit(seedPath, pubPath, ed25519.SeedSize, func() []byte {
		_, key, err := ed25519.GenerateKey(rand.Reader)
		must(err)
		return key.Seed()
	})
	ensurePublic(pubPath, ed25519.NewKeyFromSeed(seed).Public().(ed25519.PublicKey))

	pqSeed := seedForInit(pqSeedPath, pqPubPath, storesign.PqSeedSize, func() []byte {
		key, err := storesign.GeneratePqKey()
		must(err)
		return key.Bytes()
	})
	pqKey, err := storesign.NewPqKeyFromSeed(pqSeed)
	must(err)
	ensurePublic(pqPubPath, pqKey.PublicKey().Bytes())
}

func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: store-sign init | store-sign reviewed-apps.json")
	}
	if os.Args[1] == "init" {
		initKeys()
		return
	}
	raw, err := os.ReadFile(os.Args[1])
	must(err)
	seed := readSeed(seedPath, ed25519.SeedSize)
	pqKey, err := storesign.NewPqKeyFromSeed(readSeed(pqSeedPath, storesign.PqSeedSize))
	must(err)
	bundle, err := storesign.Sign(raw, ed25519.NewKeyFromSeed(seed), pqKey)
	must(err)
	out, err := json.Marshal(bundle)
	must(err)
	must(os.WriteFile(".signature/app-store.signatures.json", out, 0644))
}
