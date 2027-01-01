package controller

import (
	"log"
	"sync"
	"time"

	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

// Find avoids ErrRecordNotFound. A query-local logger also keeps bound values
// out of slow-query, debug and database error traces.
func silentAgentDB(db *gorm.DB) *gorm.DB {
	return db.Session(&gorm.Session{Logger: logger.Discard})
}

func findDeviceByDigest(db *gorm.DB, keyDigest string) (model.Device, bool, error) {
	var dev model.Device
	res := silentAgentDB(db).Where("digest = ?", keyDigest).Limit(1).Find(&dev)
	if res.Error != nil {
		return model.Device{}, false, res.Error
	}
	return dev, res.RowsAffected != 0, nil
}

// Called under the gateway lock in both handshakes. Reload the current update
// flag and require the original server binding before admitting the device.
func recheckAgentDevice(id uint64, keyDigest string) (*model.Server, model.Device, error) {
	if node, ok := singleton.ServerShared.Get(id); ok {
		dev, found, err := findDeviceByDigest(singleton.DB.Where("server_id = ?", id), keyDigest)
		if err != nil {
			return nil, model.Device{}, err
		}
		if found {
			return node, dev, nil
		}
	}
	agentRejects.add(rejectRevokedDuringHandshake)
	return nil, model.Device{}, nil
}

type agentRejectReason uint8

const (
	rejectUnknownDevice agentRejectReason = iota
	rejectBadAuthHeader
	rejectRevokedDuringHandshake
	rejectUpgradeRequired
)

var agentRejectNames = [...]string{
	rejectUnknownDevice:          "unknown_device",
	rejectBadAuthHeader:          "bad_auth_header",
	rejectRevokedDuringHandshake: "revoked_during_handshake",
	rejectUpgradeRequired:        "upgrade_required",
}

// One timer per non-empty window. No request data is retained, and even a
// burst followed by silence gets an exact count at the end of the minute.
type agentRejectLog struct {
	mu     sync.Mutex
	counts [len(agentRejectNames)]uint64
	timer  *time.Timer
}

var agentRejects agentRejectLog

func (l *agentRejectLog) add(reason agentRejectReason) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.counts[reason]++
	if l.timer == nil {
		l.timer = time.AfterFunc(time.Minute, l.flush)
	}
}

func (l *agentRejectLog) flush() {
	l.mu.Lock()
	if l.timer != nil {
		l.timer.Stop()
		l.timer = nil
	}
	counts := l.counts
	clear(l.counts[:])
	l.mu.Unlock()
	for reason, count := range counts {
		if count != 0 {
			log.Printf("Agent auth rejected reason=%s count=%d", agentRejectNames[reason], count)
		}
	}
}
