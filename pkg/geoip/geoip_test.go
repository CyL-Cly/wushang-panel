package geoip

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	maxminddb "github.com/oschwald/maxminddb-golang"
	"github.com/stretchr/testify/require"
)

func mmdbEncodeTypeSize(b *bytes.Buffer, typeNum, size int) {
	if size < 29 {
		b.WriteByte(byte((typeNum << 5) | size))
		return
	}
	b.WriteByte(byte((typeNum << 5) | 29))
	b.WriteByte(byte(size - 29))
}

func mmdbEncodeString(b *bytes.Buffer, s string) {
	// type 2 = UTF-8 string
	mmdbEncodeTypeSize(b, 2, len(s))
	b.WriteString(s)
}

func mmdbEncodeMapHeader(b *bytes.Buffer, count int) {
	// type 7 = map
	mmdbEncodeTypeSize(b, 7, count)
}

func mmdbEncodeUint16(b *bytes.Buffer, v uint16) {
	// type 5 = uint16
	var raw [2]byte
	binary.BigEndian.PutUint16(raw[:], v)
	trimmed := raw[:]
	for len(trimmed) > 0 && trimmed[0] == 0 {
		trimmed = trimmed[1:]
	}
	mmdbEncodeTypeSize(b, 5, len(trimmed))
	b.Write(trimmed)
}

func mmdbEncodeUint32(b *bytes.Buffer, v uint32) {
	// type 6 = uint32
	var raw [4]byte
	binary.BigEndian.PutUint32(raw[:], v)
	trimmed := raw[:]
	for len(trimmed) > 0 && trimmed[0] == 0 {
		trimmed = trimmed[1:]
	}
	mmdbEncodeTypeSize(b, 6, len(trimmed))
	b.Write(trimmed)
}

func mmdbEncodeUint64(b *bytes.Buffer, v uint64) {
	// type 9 = extended (type 2 = uint64 => 7 + 2 = 9)
	var raw [8]byte
	binary.BigEndian.PutUint64(raw[:], v)
	trimmed := raw[:]
	for len(trimmed) > 0 && trimmed[0] == 0 {
		trimmed = trimmed[1:]
	}
	b.WriteByte(byte(len(trimmed)))
	b.WriteByte(2)
	b.Write(trimmed)
}

func buildGeoLite2Entry(code string) []byte {
	var b bytes.Buffer
	mmdbEncodeMapHeader(&b, 1)
	mmdbEncodeString(&b, "country")
	mmdbEncodeMapHeader(&b, 1)
	mmdbEncodeString(&b, "iso_code")
	mmdbEncodeString(&b, code)
	return b.Bytes()
}

func buildIPInfoEntry(code string) []byte {
	var b bytes.Buffer
	mmdbEncodeMapHeader(&b, 1)
	mmdbEncodeString(&b, "country")
	mmdbEncodeString(&b, code)
	return b.Bytes()
}

// buildTestMMDB constructs a minimal valid IPv4 MMDB (nodeCount=1, recordSize=24):
// 0.0.0.0/1 (incl. 8.8.8.8) -> leftEntry; 128.0.0.0/1 (incl. 223.5.5.5) -> rightEntry.
func buildTestMMDB(leftEntry, rightEntry []byte, dbType string, buildEpoch uint64) []byte {
	const nodeCount = 1
	const sepLen = 16

	leftPtr := uint32(nodeCount + sepLen)
	rightPtr := uint32(nodeCount + sepLen + len(leftEntry))

	var buf bytes.Buffer
	// Node 0: two 24-bit big-endian records.
	buf.Write([]byte{byte(leftPtr >> 16), byte(leftPtr >> 8), byte(leftPtr)})
	buf.Write([]byte{byte(rightPtr >> 16), byte(rightPtr >> 8), byte(rightPtr)})
	// 16-byte data section separator.
	buf.Write(make([]byte, sepLen))
	// Data section.
	buf.Write(leftEntry)
	buf.Write(rightEntry)
	// Metadata marker.
	buf.WriteString("\xab\xcd\xefMaxMind.com")
	// Metadata map (7 keys).
	mmdbEncodeMapHeader(&buf, 7)
	mmdbEncodeString(&buf, "binary_format_major_version")
	mmdbEncodeUint16(&buf, 2)
	mmdbEncodeString(&buf, "binary_format_minor_version")
	mmdbEncodeUint16(&buf, 0)
	mmdbEncodeString(&buf, "build_epoch")
	mmdbEncodeUint64(&buf, buildEpoch)
	mmdbEncodeString(&buf, "database_type")
	mmdbEncodeString(&buf, dbType)
	mmdbEncodeString(&buf, "ip_version")
	mmdbEncodeUint16(&buf, 4)
	mmdbEncodeString(&buf, "node_count")
	mmdbEncodeUint32(&buf, nodeCount)
	mmdbEncodeString(&buf, "record_size")
	mmdbEncodeUint16(&buf, 24)
	return buf.Bytes()
}

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func TestLookupSchemasAndNormalization(t *testing.T) {
	t.Run("geolite2 nested schema", func(t *testing.T) {
		raw := buildTestMMDB(buildGeoLite2Entry("US"), buildGeoLite2Entry("CN"), "GeoLite2-Country", 1700000001)
		r, err := maxminddb.FromBytes(raw)
		require.NoError(t, err)
		require.NoError(t, validateReader(r))

		got, err := lookupReader(r, net.ParseIP("8.8.8.8"))
		require.NoError(t, err)
		require.Equal(t, "us", got)

		got, err = lookupReader(r, net.ParseIP("223.5.5.5"))
		require.NoError(t, err)
		require.Equal(t, "cn", got)
	})

	t.Run("ipinfo flat schema", func(t *testing.T) {
		raw := buildTestMMDB(buildIPInfoEntry("US"), buildIPInfoEntry("CN"), "IPinfo-Country", 1700000002)
		r, err := maxminddb.FromBytes(raw)
		require.NoError(t, err)
		require.NoError(t, validateReader(r))

		got, err := lookupReader(r, net.ParseIP("8.8.8.8"))
		require.NoError(t, err)
		require.Equal(t, "us", got)

		got, err = lookupReader(r, net.ParseIP("223.5.5.5"))
		require.NoError(t, err)
		require.Equal(t, "cn", got)
	})

	t.Run("rejects non-iso codes", func(t *testing.T) {
		raw := buildTestMMDB(buildGeoLite2Entry("GOOGLE"), buildGeoLite2Entry("12"), "GeoLite2-Country", 1700000003)
		r, err := maxminddb.FromBytes(raw)
		require.NoError(t, err)

		_, err = lookupReader(r, net.ParseIP("8.8.8.8"))
		require.Error(t, err)
		_, err = lookupReader(r, net.ParseIP("223.5.5.5"))
		require.Error(t, err)
		require.Error(t, validateReader(r))
	})
}

func TestDBRefreshAndFallback(t *testing.T) {
	validDB := buildTestMMDB(buildGeoLite2Entry("US"), buildGeoLite2Entry("CN"), "GeoLite2-Country", 1734567890)
	validSum := sha256Hex(validDB)

	t.Run("refresh happy path and mirror fallback", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/bad.sha256sum":
				w.WriteHeader(http.StatusInternalServerError)
			case "/mismatch.sha256sum":
				fmt.Fprintf(w, "%s  Country-without-asn.mmdb\n", sha256Hex([]byte("other")))
			case "/mismatch.mmdb":
				_, _ = w.Write(validDB)
			case "/good.sha256sum":
				fmt.Fprintf(w, "%s  Country-without-asn.mmdb\n", validSum)
			case "/good.mmdb":
				_, _ = w.Write(validDB)
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		}))
		defer srv.Close()

		dir := t.TempDir()
		db := NewDB([]Source{
			{Name: "mirror-1", URL: srv.URL + "/bad.mmdb", SHA256URL: srv.URL + "/bad.sha256sum"},
			{Name: "mirror-2", URL: srv.URL + "/mismatch.mmdb", SHA256URL: srv.URL + "/mismatch.sha256sum"},
			{Name: "mirror-3", URL: srv.URL + "/good.mmdb", SHA256URL: srv.URL + "/good.sha256sum"},
		})
		db.dir = dir
		db.path = filepath.Join(dir, dbFileName)

		st, err := db.Refresh(context.Background())
		require.NoError(t, err)
		require.Equal(t, "ready", st.State)
		require.Equal(t, "mirror-3", st.Source)
		require.Equal(t, uint64(1734567890), st.BuildEpoch)
		require.Equal(t, int64(len(validDB)), st.Size)
		require.Empty(t, st.LastError)

		diskBytes, err := os.ReadFile(db.path)
		require.NoError(t, err)
		require.Equal(t, validDB, diskBytes)

		cc, err := db.Lookup(net.ParseIP("223.5.5.5"))
		require.NoError(t, err)
		require.Equal(t, "cn", cc)
	})

	t.Run("preserves existing reader on checksum mismatch or corrupt mmdb", func(t *testing.T) {
		corrupt := []byte("not-a-valid-mmdb")
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/good.sha256sum":
				fmt.Fprintf(w, "%s  geoip.db\n", validSum)
			case "/good.mmdb":
				_, _ = w.Write(validDB)
			case "/bad.sha256sum":
				fmt.Fprintf(w, "%s  geoip.db\n", sha256Hex(corrupt))
			case "/bad.mmdb":
				_, _ = w.Write(corrupt)
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		}))
		defer srv.Close()

		dir := t.TempDir()
		db := NewDB([]Source{{Name: "good", URL: srv.URL + "/good.mmdb", SHA256URL: srv.URL + "/good.sha256sum"}})
		db.dir = dir
		db.path = filepath.Join(dir, dbFileName)
		_, err := db.Refresh(context.Background())
		require.NoError(t, err)

		// Switch source to corrupt MMDB with matching SHA-256.
		db.sources = []Source{{Name: "corrupt", URL: srv.URL + "/bad.mmdb", SHA256URL: srv.URL + "/bad.sha256sum"}}
		st, err := db.Refresh(context.Background())
		require.Error(t, err)
		require.Equal(t, "ready", st.State)
		require.NotEmpty(t, st.LastError)

		// Existing reader and disk file stay intact.
		cc, err := db.Lookup(net.ParseIP("8.8.8.8"))
		require.NoError(t, err)
		require.Equal(t, "us", cc)
		diskBytes, err := os.ReadFile(db.path)
		require.NoError(t, err)
		require.Equal(t, validDB, diskBytes)
	})

	t.Run("concurrent refresh returns ErrAlreadyUpdating", func(t *testing.T) {
		started := make(chan struct{})
		release := make(chan struct{})
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/sum" {
				select {
				case <-started:
				default:
					close(started)
				}
				<-release
				fmt.Fprintf(w, "%s  geoip.db\n", validSum)
				return
			}
			_, _ = w.Write(validDB)
		}))
		defer srv.Close()

		dir := t.TempDir()
		db := NewDB([]Source{{Name: "slow", URL: srv.URL + "/db", SHA256URL: srv.URL + "/sum"}})
		db.dir = dir
		db.path = filepath.Join(dir, dbFileName)

		done := make(chan error, 1)
		go func() {
			_, err := db.Refresh(context.Background())
			done <- err
		}()
		<-started
		require.Equal(t, "updating", db.GetStatus().State)

		_, err := db.Refresh(context.Background())
		require.ErrorIs(t, err, ErrAlreadyUpdating)

		close(release)
		require.NoError(t, <-done)
	})
}

func TestDBInitDiskAndEnsureOnReady(t *testing.T) {
	validDB := buildTestMMDB(buildGeoLite2Entry("US"), buildGeoLite2Entry("CN"), "GeoLite2-Country", 1734567891)
	validSum := sha256Hex(validDB)

	t.Run("loads valid local file without hitting network", func(t *testing.T) {
		var hits atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			hits.Add(1)
			w.WriteHeader(http.StatusInternalServerError)
		}))
		defer srv.Close()

		dir := t.TempDir()
		require.NoError(t, os.WriteFile(filepath.Join(dir, dbFileName), validDB, 0o600))

		db := NewDB([]Source{{Name: "never", URL: srv.URL + "/db", SHA256URL: srv.URL + "/sum"}})
		db.Init(dir, nil)

		require.Equal(t, int32(0), hits.Load())
		require.Equal(t, "local", db.GetStatus().Source)
		require.Equal(t, "ready", db.GetStatus().State)
		cc, err := db.Lookup(net.ParseIP("8.8.8.8"))
		require.NoError(t, err)
		require.Equal(t, "us", cc)
	})

	t.Run("triggers background download and calls onReady when missing", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/sum" {
				fmt.Fprintf(w, "%s  geoip.db\n", validSum)
				return
			}
			_, _ = w.Write(validDB)
		}))
		defer srv.Close()

		ready := make(chan struct{}, 1)
		db := NewDB([]Source{{Name: "bg", URL: srv.URL + "/db", SHA256URL: srv.URL + "/sum"}})
		db.Init(t.TempDir(), func() {
			ready <- struct{}{}
		})

		select {
		case <-ready:
		case <-time.After(5 * time.Second):
			t.Fatal("timed out waiting for background GeoIP download")
		}
		cc, err := db.Lookup(net.ParseIP("223.5.5.5"))
		require.NoError(t, err)
		require.Equal(t, "cn", cc)
	})
}
