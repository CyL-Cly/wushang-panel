package geoip

import (
	"crypto/sha256"
	"fmt"
	"github.com/stretchr/testify/require"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"path/filepath"
	"testing"
)

func TestRegionDownload(t *testing.T) {
	d := &RegionDB{name: "test.xdb", size: 4, hash: fmt.Sprintf("%x", sha256.Sum256([]byte("good")))}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, r.URL.Path[1:]) }))
	defer server.Close()
	path := filepath.Join(t.TempDir(), d.name)
	require.NoError(t, d.download(path, server.URL+"/good"))
	for _, bad := range []string{"evil", "goodextra", "x"} {
		require.Error(t, d.download(path, server.URL+"/"+bad))
		require.True(t, d.valid(path))
	}
}

func TestRegionPinned(t *testing.T) {
	dir := os.Getenv("WUSHANG_REGION_DIR")
	if dir == "" {
		t.Skip("set WUSHANG_REGION_DIR for pinned databases or download")
	}
	for i, d := range NewRegionDBs() {
		t.Run(d.name, func(t *testing.T) {
			reader, err := d.open(dir)
			require.NoError(t, err)
			defer reader.Close()
			d.reader = reader
			for _, ip := range [][]string{{"8.8.8.8", "223.5.5.5", "114.114.114.114", "203.0.113.8"}, {"2001:4860:4860::8888", "2400:3200::1"}}[i] {
				region, ok := d.Lookup(netip.MustParseAddr(ip))
				require.True(t, ok)
				t.Log(ip, region)
				if ip == "203.0.113.8" {
					require.Empty(t, region)
				} else {
					require.NotEmpty(t, region)
				}
			}
		})
	}
}
