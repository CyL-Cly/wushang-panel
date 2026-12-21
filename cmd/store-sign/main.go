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

const seedPath = ".signature/app-store.seed"

func must(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
func main() {
	if len(os.Args) != 2 {
		log.Fatal("usage: store-sign init | store-sign reviewed-apps.json")
	}
	if os.Args[1] == "init" {
		must(os.MkdirAll(".signature", 0700))
		pub, key, err := ed25519.GenerateKey(rand.Reader)
		must(err)
		f, err := os.OpenFile(seedPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		must(err)
		_, err = f.WriteString(hex.EncodeToString(key.Seed()))
		must(err)
		must(f.Close())
		must(os.WriteFile(".signature/app-store.pub", []byte(hex.EncodeToString(pub)), 0644))
		return
	}
	raw, err := os.ReadFile(os.Args[1])
	must(err)
	seedText, err := os.ReadFile(seedPath)
	must(err)
	seed, err := hex.DecodeString(strings.TrimSpace(string(seedText)))
	must(err)
	if len(seed) != ed25519.SeedSize {
		log.Fatal("invalid signing seed")
	}
	bundle, err := storesign.Sign(raw, ed25519.NewKeyFromSeed(seed))
	must(err)
	out, err := json.Marshal(bundle)
	must(err)
	must(os.WriteFile(".signature/app-store.signatures.json", out, 0644))
}
