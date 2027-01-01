package singleton

import (
	"cmp"
	"context"
	"log"
	"slices"
	"strings"
	"sync"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/ddns"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
)

type ServerClass struct {
	class[uint64, *model.Server]

	// lifecycleMu serializes changes to the authoritative server entries with
	// synchronous ServiceSentinel report processing.
	lifecycleMu sync.RWMutex

	uuidToID map[string]uint64

	// addressVersion increments on every GeoIP replacement so refresh CAS can
	// distinguish two writes that happen to carry the same IP (e.g. reconnect).
	// Guarded by listMu together with list.
	addressVersion map[uint64]uint64

	sortedListForGuest []*model.Server
}

// AddressSnapshot is an atomic read of a server's GeoIP plus its metadata
// version, used as the expected value for location refresh CAS.
type AddressSnapshot struct {
	IP          model.IP
	CountryCode string
	Province    string
	Version     uint64
}

func NewServerClass() *ServerClass {
	sc := &ServerClass{
		class: class[uint64, *model.Server]{
			list: make(map[uint64]*model.Server),
		},
		uuidToID:       make(map[string]uint64),
		addressVersion: make(map[uint64]uint64),
	}

	var servers []model.Server
	DB.Find(&servers)
	for i := range servers {
		innerS := &servers[i]
		model.InitServer(innerS)
		sc.list[innerS.ID] = innerS
		sc.uuidToID[innerS.UUID] = innerS.ID
	}
	sc.sortList()

	return sc
}

func (c *ServerClass) lockLifecycleRead() {
	c.lifecycleMu.RLock()
}

func (c *ServerClass) unlockLifecycleRead() {
	c.lifecycleMu.RUnlock()
}

func (c *ServerClass) lockLifecycleWrite() {
	c.lifecycleMu.Lock()
}

func (c *ServerClass) unlockLifecycleWrite() {
	c.lifecycleMu.Unlock()
}

func (c *ServerClass) Update(s *model.Server, uuid string) {
	c.lockLifecycleWrite()
	defer c.unlockLifecycleWrite()

	c.listMu.Lock()

	c.list[s.ID] = s
	if uuid != "" {
		c.uuidToID[uuid] = s.ID
	}

	c.listMu.Unlock()

	if s.EnableDDNS {
		if err := c.UpdateDDNS(s, nil); err != nil {
			log.Printf("NEZHA>> Failed to update DDNS for server %d: %v", err, s.ID)
		}
	}

	c.sortList()
	overviewRevision.Add(1)
}

func (c *ServerClass) Delete(idList []uint64) {
	c.lockLifecycleWrite()
	defer c.unlockLifecycleWrite()
	cancelAlertDeliveriesForServers(idList)

	c.listMu.Lock()

	for _, id := range idList {
		s, ok := c.list[id]
		if !ok {
			continue
		}
		delete(c.uuidToID, s.UUID)
		delete(c.list, id)
		delete(c.addressVersion, id)
	}

	c.listMu.Unlock()

	c.sortList()
	overviewRevision.Add(1)
}

func (c *ServerClass) GetSortedListForGuest() []*model.Server {
	c.sortedListMu.RLock()
	defer c.sortedListMu.RUnlock()

	return slices.Clone(c.sortedListForGuest)
}

// Publish new metadata without racing readers of the previous inventory.
func (c *ServerClass) SetAddress(id uint64, addr model.GeoIP) {
	c.lockLifecycleWrite()
	defer c.unlockLifecycleWrite()
	c.listMu.Lock()
	old := c.list[id]
	if old == nil {
		c.listMu.Unlock()
		return
	}
	next := old.RuntimeCopy(old.RuntimeSnapshot())
	next.CopyFromRunningServer(old)
	next.GeoIP = &addr
	c.list[id] = next
	if c.addressVersion == nil {
		c.addressVersion = make(map[uint64]uint64)
	}
	c.addressVersion[id]++
	c.listMu.Unlock()
	c.sortList()
}

// SnapshotAddress returns the recorded GeoIP and its version as one consistent
// snapshot under listMu.
func (c *ServerClass) SnapshotAddress(id uint64) (AddressSnapshot, bool) {
	c.listMu.RLock()
	defer c.listMu.RUnlock()
	s := c.list[id]
	if s == nil || s.GeoIP == nil {
		return AddressSnapshot{}, false
	}
	return AddressSnapshot{
		IP:          s.GeoIP.IP,
		CountryCode: s.GeoIP.CountryCode,
		Province:    s.GeoIP.Province,
		Version:     c.addressVersion[id],
	}, true
}

// UpdateAddressLocation applies a location-only update when both the recorded IP
// and the address version still match the caller's snapshot.
//
// A background refresh works from a snapshot: if the node reconnected meanwhile
// and recorded a new IP (or re-recorded the same IP with fresh metadata),
// replacing fields from the stale snapshot would overwrite that newer entry.
// provinceKnown distinguishes a resolved empty province (which must clear a
// stale value) from an unresolved lookup (which keeps the previous value only
// when the country itself did not change).
func (c *ServerClass) UpdateAddressLocation(id uint64, ip model.IP, version uint64, countryCode, province string, provinceKnown bool) bool {
	c.lockLifecycleWrite()
	defer c.unlockLifecycleWrite()

	c.listMu.Lock()
	old := c.list[id]
	if old == nil || old.GeoIP == nil || old.GeoIP.IP != ip || c.addressVersion[id] != version {
		c.listMu.Unlock()
		return false
	}

	next := old.RuntimeCopy(old.RuntimeSnapshot())
	next.CopyFromRunningServer(old)
	updated := *old.GeoIP
	countryChanged := updated.CountryCode != countryCode
	updated.CountryCode = countryCode
	if provinceKnown {
		updated.Province = province
	} else if countryChanged {
		updated.Province = ""
	}
	next.GeoIP = &updated
	c.list[id] = next
	if c.addressVersion == nil {
		c.addressVersion = make(map[uint64]uint64)
	}
	c.addressVersion[id]++
	c.listMu.Unlock()

	c.sortList()
	return true
}
func (c *ServerClass) UpdateDDNS(server *model.Server, ip *model.IP) error {
	confServers := strings.Split(Conf.DNSServers, ",")
	ctx := context.WithValue(context.Background(), ddns.DNSServerKey{}, utils.IfOr(confServers[0] != "", confServers, utils.DNSServers))

	providers, err := DDNSShared.GetDDNSProvidersFromProfiles(server.DDNSProfiles, utils.IfOr(ip != nil, ip, &server.GeoIP.IP), server.GetUserID())
	if err != nil {
		return err
	}

	for _, provider := range providers {
		domains := server.OverrideDDNSDomains[provider.GetProfileID()]
		go func(provider *ddns.Provider) {
			provider.UpdateDomain(ctx, domains...)
		}(provider)
	}

	return nil
}

func (c *ServerClass) sortList() {
	c.listMu.RLock()
	defer c.listMu.RUnlock()
	c.sortedListMu.Lock()
	defer c.sortedListMu.Unlock()

	c.sortedList = utils.MapValuesToSlice(c.list)
	// 按照服务器 ID 排序的具体实现（ID越大越靠前）
	slices.SortStableFunc(c.sortedList, func(a, b *model.Server) int {
		if a.DisplayIndex == b.DisplayIndex {
			return cmp.Compare(a.ID, b.ID)
		}
		return cmp.Compare(b.DisplayIndex, a.DisplayIndex)
	})

	c.sortedListForGuest = make([]*model.Server, 0, len(c.sortedList))
	for _, s := range c.sortedList {
		if !s.HideForGuest {
			c.sortedListForGuest = append(c.sortedListForGuest, s)
		}
	}
}
