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

	sortedListForGuest []*model.Server
}

func NewServerClass() *ServerClass {
	sc := &ServerClass{
		class: class[uint64, *model.Server]{
			list: make(map[uint64]*model.Server),
		},
		uuidToID: make(map[string]uint64),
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
	}

	c.listMu.Unlock()

	c.sortList()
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
	c.listMu.Unlock()
	c.sortList()
}

// UpdateAddressLocation applies a location-only update when the recorded IP is
// still the one the caller resolved.
//
// A background refresh works from a snapshot: if the node reconnected meanwhile
// and recorded a new IP, replacing the whole address structure would overwrite
// that fresh metadata with a stale one. The compare-and-swap keeps the newest
// IP and only rewrites the location fields of an unchanged entry. provinceKnown
// distinguishes a resolved empty province (which must clear a stale value) from
// an unresolved lookup (which must keep the previous value).
func (c *ServerClass) UpdateAddressLocation(id uint64, ip model.IP, countryCode, province string, provinceKnown bool) bool {
	c.lockLifecycleWrite()
	defer c.unlockLifecycleWrite()

	c.listMu.Lock()
	old := c.list[id]
	if old == nil || old.GeoIP == nil || old.GeoIP.IP != ip {
		c.listMu.Unlock()
		return false
	}

	next := old.RuntimeCopy(old.RuntimeSnapshot())
	next.CopyFromRunningServer(old)
	updated := *old.GeoIP
	updated.CountryCode = countryCode
	if provinceKnown {
		updated.Province = province
	}
	next.GeoIP = &updated
	c.list[id] = next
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
