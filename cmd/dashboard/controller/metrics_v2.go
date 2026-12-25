package controller

import (
	"log"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/tsdb"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

func maximumTemperature(temperatures []model.SensorTemperature) float64 {
	if len(temperatures) == 0 {
		return 0
	}
	maximum := temperatures[0].Temperature
	for _, sensor := range temperatures[1:] {
		if sensor.Temperature > maximum {
			maximum = sensor.Temperature
		}
	}
	return maximum
}

func recordState(lease model.StateStreamLease, clientID uint64, innerState model.HostState) bool {
	lastActive := time.Now()
	accepted := lease.UpdateStateWithSideEffect(&innerState, lastActive, func() error {
		maxTemp := maximumTemperature(innerState.Temperatures)
		maxGPU := 0.0
		for _, g := range innerState.GPU {
			if g > maxGPU {
				maxGPU = g
			}
		}
		if singleton.TSDBEnabled() {
			if err := singleton.TSDBShared.WriteServerMetrics(&tsdb.ServerMetrics{
				ServerID:       clientID,
				DiskRead:       innerState.DiskRead,
				DiskWrite:      innerState.DiskWrite,
				NoGPU:          len(innerState.GPU) == 0,
				NoTemperature:  len(innerState.Temperatures) == 0,
				Timestamp:      lastActive,
				CPU:            innerState.CPU,
				MemUsed:        innerState.MemUsed,
				SwapUsed:       innerState.SwapUsed,
				DiskUsed:       innerState.DiskUsed,
				NetInSpeed:     innerState.NetInSpeed,
				NetOutSpeed:    innerState.NetOutSpeed,
				NetInTransfer:  innerState.NetInTransfer,
				NetOutTransfer: innerState.NetOutTransfer,
				Load1:          innerState.Load1,
				Load5:          innerState.Load5,
				Load15:         innerState.Load15,
				TCPConnCount:   innerState.TcpConnCount,
				UDPConnCount:   innerState.UdpConnCount,
				ProcessCount:   innerState.ProcessCount,
				Temperature:    maxTemp,
				Sensors:        innerState.Temperatures,
				Uptime:         innerState.Uptime,
				GPU:            maxGPU,
			}); err != nil {
				log.Printf("NEZHA>> Failed to write server metrics to TSDB: %v", err)
			}
		}
		if singleton.OnlineHistoryShared != nil {
			singleton.OnlineHistoryShared.RecordOnline(clientID, lastActive)
		}
		return nil
	})
	return accepted
}
