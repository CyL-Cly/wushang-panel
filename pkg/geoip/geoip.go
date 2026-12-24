package geoip

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	maxminddb "github.com/oschwald/maxminddb-golang"
)

const (
	dbFileName   = "geoip.db"
	maxDBSize    = 32 << 20 // 32 MiB
	maxSumSize   = 4 << 10  // 4 KiB
	retryBackoff = 5 * time.Minute
)

var (
	// ErrNotReady indicates that no valid GeoIP database is currently loaded.
	ErrNotReady = errors.New("geoip database not ready")
	// ErrAlreadyUpdating indicates that a GeoIP refresh is already in progress.
	ErrAlreadyUpdating = errors.New("geoip database is already updating")
	// ErrNotConfigured indicates that Init has not been called with a storage directory.
	ErrNotConfigured = errors.New("geoip directory not configured")
)

// Status describes the current runtime state of the GeoIP database.
type Status struct {
	State      string `json:"state"`
	UpdatedAt  int64  `json:"updated_at,omitempty"`
	BuildEpoch uint64 `json:"build_epoch,omitempty"`
	Size       int64  `json:"size,omitempty"`
	Source     string `json:"source,omitempty"`
	LastError  string `json:"last_error,omitempty"`
}

// Source defines a hardcoded MMDB mirror and its SHA-256 checksum URL.
type Source struct {
	Name      string
	URL       string
	SHA256URL string
}

// DefaultSources returns the ordered list of GeoIP mirrors.
// Country-without-asn.mmdb is used so cloud/CDN IPs map to ISO-2 country codes.
func DefaultSources() []Source {
	return []Source{
		{
			Name:      "raw.githubusercontent.com",
			URL:       "https://raw.githubusercontent.com/Loyalsoldier/geoip/release/Country-without-asn.mmdb",
			SHA256URL: "https://raw.githubusercontent.com/Loyalsoldier/geoip/release/Country-without-asn.mmdb.sha256sum",
		},
		{
			Name:      "cdn.jsdelivr.net",
			URL:       "https://cdn.jsdelivr.net/gh/Loyalsoldier/geoip@release/Country-without-asn.mmdb",
			SHA256URL: "https://cdn.jsdelivr.net/gh/Loyalsoldier/geoip@release/Country-without-asn.mmdb.sha256sum",
		},
		{
			Name:      "gh-proxy.com",
			URL:       "https://gh-proxy.com/https://raw.githubusercontent.com/Loyalsoldier/geoip/release/Country-without-asn.mmdb",
			SHA256URL: "https://gh-proxy.com/https://raw.githubusercontent.com/Loyalsoldier/geoip/release/Country-without-asn.mmdb.sha256sum",
		},
	}
}

func newDefaultHTTPClient() *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}).DialContext
	transport.TLSHandshakeTimeout = 10 * time.Second
	transport.ResponseHeaderTimeout = 15 * time.Second
	return &http.Client{
		Transport: transport,
		Timeout:   60 * time.Second,
	}
}

// DB manages an in-memory MaxMind DB backed by a local file and remote mirrors.
type DB struct {
	mu       sync.RWMutex
	dir      string
	path     string
	sources  []Source
	client   *http.Client
	reader   *maxminddb.Reader
	updating bool
	retryAt  time.Time
	status   Status
	onReady  func()
}

// NewDB creates a new GeoIP DB manager using the provided mirrors.
func NewDB(sources []Source) *DB {
	copied := make([]Source, len(sources))
	copy(copied, sources)
	return &DB{
		sources: copied,
		client:  newDefaultHTTPClient(),
		status: Status{
			State: "uninitialized",
		},
	}
}

var defaultDB = NewDB(DefaultSources())

// Init configures the default GeoIP storage directory, loads any valid cached
// database synchronously, and triggers a background download if needed.
func Init(dir string, onReady func()) {
	defaultDB.Init(dir, onReady)
}

// Ensure triggers a non-blocking background download when no database is loaded.
func Ensure() {
	defaultDB.Ensure()
}

// Refresh forces a synchronous download and atomic swap of the default GeoIP database.
func Refresh(ctx context.Context) (Status, error) {
	return defaultDB.Refresh(ctx)
}

// Lookup resolves an IP address to a lowercase ISO-2 country code.
func Lookup(ip net.IP) (string, error) {
	return defaultDB.Lookup(ip)
}

// GetStatus returns the current status snapshot of the default GeoIP database.
func GetStatus() Status {
	return defaultDB.GetStatus()
}

// Init configures the storage directory, attempts to load a valid cached DB
// synchronously, and triggers Ensure() in the background if none is loaded.
func (d *DB) Init(dir string, onReady func()) {
	d.mu.Lock()
	d.dir = dir
	d.path = filepath.Join(dir, dbFileName)
	d.onReady = onReady
	d.retryAt = time.Time{}
	d.mu.Unlock()

	if err := d.loadFromDisk(); err == nil {
		return
	}
	d.Ensure()
}

// Ensure starts a background download when no database is loaded and retry backoff has elapsed.
func (d *DB) Ensure() {
	d.mu.Lock()
	if d.dir == "" || d.reader != nil || d.updating || time.Now().Before(d.retryAt) {
		d.mu.Unlock()
		return
	}
	d.updating = true
	dir := d.dir
	path := d.path
	sources := append([]Source(nil), d.sources...)
	client := d.client
	onReady := d.onReady
	d.mu.Unlock()

	go func() {
		status, err := d.applyDownload(context.Background(), dir, path, sources, client)
		if err != nil {
			log.Printf("NEZHA>> GeoIP auto-download failed: %v", err)
			d.mu.Lock()
			d.retryAt = time.Now().Add(retryBackoff)
			d.mu.Unlock()
			time.AfterFunc(retryBackoff, d.Ensure)
			return
		}
		log.Printf("NEZHA>> GeoIP database ready from %s (%d bytes)", status.Source, status.Size)
		if onReady != nil {
			onReady()
		}
	}()
}

// Refresh synchronously downloads, verifies, persists, and swaps the GeoIP database.
func (d *DB) Refresh(ctx context.Context) (Status, error) {
	d.mu.Lock()
	if d.dir == "" {
		st := d.statusLocked()
		d.mu.Unlock()
		return st, ErrNotConfigured
	}
	if d.updating {
		st := d.statusLocked()
		d.mu.Unlock()
		return st, ErrAlreadyUpdating
	}
	d.updating = true
	dir := d.dir
	path := d.path
	sources := append([]Source(nil), d.sources...)
	client := d.client
	d.mu.Unlock()

	return d.applyDownload(ctx, dir, path, sources, client)
}

func (d *DB) applyDownload(ctx context.Context, dir, path string, sources []Source, client *http.Client) (Status, error) {
	data, reader, sourceName, err := downloadAndValidate(ctx, sources, client)
	if err != nil {
		d.mu.Lock()
		d.updating = false
		if d.reader != nil {
			d.status.State = "ready"
		} else {
			d.status.State = "error"
		}
		d.status.LastError = err.Error()
		st := d.statusLocked()
		d.mu.Unlock()
		return st, err
	}

	if err := writeAtomic(dir, path, data); err != nil {
		d.mu.Lock()
		d.updating = false
		if d.reader != nil {
			d.status.State = "ready"
		} else {
			d.status.State = "error"
		}
		d.status.LastError = err.Error()
		st := d.statusLocked()
		d.mu.Unlock()
		return st, err
	}

	d.mu.Lock()
	d.reader = reader
	d.updating = false
	d.retryAt = time.Time{}
	d.status = Status{
		State:      "ready",
		UpdatedAt:  time.Now().Unix(),
		BuildEpoch: uint64(reader.Metadata.BuildEpoch),
		Size:       int64(len(data)),
		Source:     sourceName,
		LastError:  "",
	}
	st := d.statusLocked()
	d.mu.Unlock()
	return st, nil
}

func (d *DB) loadFromDisk() error {
	d.mu.RLock()
	path := d.path
	d.mu.RUnlock()
	if path == "" {
		return ErrNotConfigured
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > maxDBSize {
		return errors.New("invalid cached geoip database size")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	reader, err := maxminddb.FromBytes(data)
	if err != nil {
		return err
	}
	if err := validateReader(reader); err != nil {
		return err
	}

	d.mu.Lock()
	d.reader = reader
	d.status = Status{
		State:      "ready",
		UpdatedAt:  info.ModTime().Unix(),
		BuildEpoch: uint64(reader.Metadata.BuildEpoch),
		Size:       int64(len(data)),
		Source:     "local",
	}
	d.mu.Unlock()
	return nil
}

// Lookup resolves ip to a lowercase ISO-2 country code.
func (d *DB) Lookup(ip net.IP) (string, error) {
	if ip == nil {
		return "", errors.New("invalid IP address")
	}
	d.mu.RLock()
	reader := d.reader
	hasDir := d.dir != ""
	d.mu.RUnlock()

	if reader == nil {
		if hasDir {
			d.Ensure()
		}
		return "", ErrNotReady
	}
	return lookupReader(reader, ip)
}

// GetStatus returns a thread-safe snapshot of the database status.
func (d *DB) GetStatus() Status {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.statusLocked()
}

func (d *DB) statusLocked() Status {
	st := d.status
	if d.updating {
		st.State = "updating"
	}
	return st
}

type geoLite2Record struct {
	Country struct {
		ISOCode string `maxminddb:"iso_code"`
	} `maxminddb:"country"`
	RegisteredCountry struct {
		ISOCode string `maxminddb:"iso_code"`
	} `maxminddb:"registered_country"`
	Continent struct {
		Code string `maxminddb:"code"`
	} `maxminddb:"continent"`
}

type ipinfoRecord struct {
	Country     string `maxminddb:"country"`
	CountryCode string `maxminddb:"country_code"`
	Continent   string `maxminddb:"continent"`
}

func normalizeCode(code string) string {
	code = strings.ToLower(strings.TrimSpace(code))
	if len(code) != 2 {
		return ""
	}
	if code[0] < 'a' || code[0] > 'z' || code[1] < 'a' || code[1] > 'z' {
		return ""
	}
	return code
}

func lookupReader(db *maxminddb.Reader, ip net.IP) (string, error) {
	var g geoLite2Record
	if err := db.Lookup(ip, &g); err == nil {
		for _, candidate := range []string{g.Country.ISOCode, g.RegisteredCountry.ISOCode, g.Continent.Code} {
			if code := normalizeCode(candidate); code != "" {
				return code, nil
			}
		}
	}

	var f ipinfoRecord
	if err := db.Lookup(ip, &f); err == nil {
		for _, candidate := range []string{f.Country, f.CountryCode, f.Continent} {
			if code := normalizeCode(candidate); code != "" {
				return code, nil
			}
		}
	}

	return "", errors.New("IP not found")
}

func validateReader(r *maxminddb.Reader) error {
	checks := []struct {
		ip   string
		want string
	}{
		{ip: "8.8.8.8", want: "us"},
		{ip: "223.5.5.5", want: "cn"},
	}
	for _, c := range checks {
		got, err := lookupReader(r, net.ParseIP(c.ip))
		if err != nil {
			return fmt.Errorf("geoip smoke check %s failed: %w", c.ip, err)
		}
		if got != c.want {
			return fmt.Errorf("geoip smoke check %s got %q, want %q", c.ip, got, c.want)
		}
	}
	return nil
}

func parseSHA256Sum(body []byte) (string, error) {
	fields := bytes.Fields(body)
	if len(fields) == 0 {
		return "", errors.New("empty sha256sum response")
	}
	sum := strings.ToLower(string(fields[0]))
	if len(sum) != 64 {
		return "", fmt.Errorf("invalid sha256 length: %d", len(sum))
	}
	if _, err := hex.DecodeString(sum); err != nil {
		return "", fmt.Errorf("invalid sha256 hex: %w", err)
	}
	return sum, nil
}

func fetchLimited(ctx context.Context, client *http.Client, rawURL string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %s", resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("response exceeds %d bytes", limit)
	}
	return data, nil
}

func downloadAndValidate(ctx context.Context, sources []Source, client *http.Client) ([]byte, *maxminddb.Reader, string, error) {
	if len(sources) == 0 {
		return nil, nil, "", errors.New("no geoip sources configured")
	}
	if client == nil {
		client = newDefaultHTTPClient()
	}
	var errs []string
	for _, src := range sources {
		if err := ctx.Err(); err != nil {
			return nil, nil, "", err
		}
		sumBody, err := fetchLimited(ctx, client, src.SHA256URL, maxSumSize)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s checksum: %v", src.Name, err))
			continue
		}
		wantSum, err := parseSHA256Sum(sumBody)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s checksum parse: %v", src.Name, err))
			continue
		}
		data, err := fetchLimited(ctx, client, src.URL, maxDBSize)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s download: %v", src.Name, err))
			continue
		}
		got := sha256.Sum256(data)
		gotSum := hex.EncodeToString(got[:])
		if gotSum != wantSum {
			errs = append(errs, fmt.Sprintf("%s sha256 mismatch: got %s want %s", src.Name, gotSum, wantSum))
			continue
		}
		reader, err := maxminddb.FromBytes(data)
		if err != nil {
			errs = append(errs, fmt.Sprintf("%s invalid mmdb: %v", src.Name, err))
			continue
		}
		if err := validateReader(reader); err != nil {
			errs = append(errs, fmt.Sprintf("%s validation: %v", src.Name, err))
			continue
		}
		return data, reader, src.Name, nil
	}
	return nil, nil, "", fmt.Errorf("all geoip mirrors failed: %s", strings.Join(errs, "; "))
}

func writeAtomic(dir, path string, data []byte) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, "geoip-*.tmp")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(0o600); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return err
	}
	cleanup = false
	return nil
}
