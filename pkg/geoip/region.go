package geoip

import (
	"crypto/sha256"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/lionsoul2014/ip2region/binding/golang/xdb"
)

// One file-backed searcher per IP family. Keep network I/O off the agent connection.
type RegionDB struct {
	version    *xdb.Version
	name, hash string
	size       int64
	mu         sync.Mutex
	reader     *xdb.Searcher
	loading    bool
	retry      time.Time
	onReady    []func()
}

func (d *RegionDB) AddOnReady(fn func()) {
	if fn == nil {
		return
	}
	d.mu.Lock()
	d.onReady = append(d.onReady, fn)
	d.mu.Unlock()
}

func (d *RegionDB) LoadExisting(dir string) bool {
	d.mu.Lock()
	if d.reader != nil {
		d.mu.Unlock()
		return true
	}
	d.mu.Unlock()

	path := filepath.Join(dir, d.name)
	if !d.valid(path) {
		return false
	}
	reader, err := xdb.NewWithFileOnly(d.version, path)
	if err != nil {
		return false
	}
	d.mu.Lock()
	if d.reader == nil {
		d.reader = reader
	} else {
		reader.Close()
	}
	d.mu.Unlock()
	return true
}

func NewRegionDBs() [2]*RegionDB {
	return [2]*RegionDB{
		{version: xdb.IPv4, name: "ip2region_v4.xdb", size: 11122036, hash: "8e31bbdccb5bf21028af10592d4312ec975da0bffa108c0c5d862a12190f9ad3"},
		{version: xdb.IPv6, name: "ip2region_v6.xdb", size: 37277813, hash: "939f6b46bd2b8bec3cf7c5ceb8ba782266ae9b1f35b5ba7916700dec0b7506ed"},
	}
}

func (d *RegionDB) Status() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	switch {
	case d.reader != nil:
		return "就绪"
	case d.loading:
		return "校验或下载中"
	case !d.retry.IsZero():
		return "下载或校验失败，将自动重试"
	default:
		return "待加载"
	}
}

func (d *RegionDB) Ensure(dir string) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.loading || d.reader != nil || time.Now().Before(d.retry) {
		return
	}
	d.loading = true
	go func() {
		reader, err := d.open(dir)
		d.mu.Lock()
		d.loading = false
		if err != nil {
			log.Printf("SSH IP 库 %s: %v", d.name, err)
			d.retry = time.Now().Add(5 * time.Minute)
			d.mu.Unlock()
			return
		}
		d.reader = reader
		callbacks := append([]func(){}, d.onReady...)
		d.mu.Unlock()
		for _, fn := range callbacks {
			fn()
		}
	}()
}

func (d *RegionDB) valid(path string) bool {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() != d.size {
		return false
	}
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(f, d.size+1))
	return err == nil && n == d.size && fmt.Sprintf("%x", h.Sum(nil)) == d.hash
}

func (d *RegionDB) download(path, url string) error {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{
		Timeout:   10 * time.Second,
		KeepAlive: 30 * time.Second,
	}).DialContext
	transport.TLSHandshakeTimeout = 10 * time.Second
	transport.ResponseHeaderTimeout = 20 * time.Second
	client := http.Client{
		Transport: transport,
		Timeout:   180 * time.Second,
	}
	res, err := client.Get(url)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("HTTP %s", res.Status)
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), d.name+"-*.part")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = io.Copy(tmp, io.LimitReader(res.Body, d.size+1))
	closeErr := tmp.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	if !d.valid(tmp.Name()) {
		return fmt.Errorf("invalid size or SHA-256")
	}
	return os.Rename(tmp.Name(), path)
}

func (d *RegionDB) open(dir string) (*xdb.Searcher, error) {
	path := filepath.Join(dir, d.name)
	if !d.valid(path) {
		if err := os.MkdirAll(dir, 0700); err != nil {
			return nil, err
		}
		rawURL := "https://raw.githubusercontent.com/lionsoul2014/ip2region/v3.18.0/data/" + d.name
		urls := []string{rawURL}
		if d.size < 20<<20 {
			urls = append(urls, "https://cdn.jsdelivr.net/gh/lionsoul2014/ip2region@v3.18.0/data/"+d.name)
		}
		urls = append(urls, "https://gh-proxy.com/"+rawURL)
		var lastErr error
		for _, url := range urls {
			if err := d.download(path, url); err == nil {
				lastErr = nil
				break
			} else {
				lastErr = err
			}
		}
		if lastErr != nil {
			return nil, lastErr
		}
	}
	return xdb.NewWithFileOnly(d.version, path)
}

// Lookup returns only geographical fields, excluding ISP and ISO code.
// A false result keeps the event pending while its database is unavailable.
func (d *RegionDB) Lookup(addr netip.Addr) (string, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.reader == nil {
		return "", false
	}
	raw, err := d.reader.Search(addr.AsSlice())
	if err != nil {
		d.reader.Close()
		d.reader = nil
		d.retry = time.Now().Add(time.Minute)
		return "", false
	}
	switch strings.ToLower(strings.SplitN(raw, "|", 2)[0]) {
	case "reserved", "unknown", "private", "内网ip", "未知", "保留地址":
		return "", true
	}
	var parts []string
	for i, s := range strings.Split(raw, "|") {
		if i == 3 {
			break
		}
		if s != "" && s != "0" && s != "-" && (len(parts) == 0 || parts[len(parts)-1] != s) {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, " / "), true
}
