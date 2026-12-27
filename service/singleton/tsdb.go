package singleton

import (
	"errors"
	"log"
	"time"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/tsdb"
)

var TSDBShared *tsdb.TSDB

var openTSDB = tsdb.Open

// tsdbWritesPaused mirrors openTSDB's indirection so tests can simulate a runtime
// disk-full write pause on a live, still-queryable TSDB instance.
var tsdbWritesPaused = func(db *tsdb.TSDB) bool { return db.WritesPaused() }

func InitTSDB() error {
	config := &tsdb.Config{
		RetentionDays:      30,
		MinFreeDiskSpaceGB: 1,
		MaxMemoryMB:        256,
	}

	if Conf.TSDB.DataPath != "" {
		config.DataPath = Conf.TSDB.DataPath
	}
	if Conf.TSDB.RetentionDays > 0 {
		config.RetentionDays = Conf.TSDB.RetentionDays
	}
	if Conf.TSDB.MinFreeDiskSpaceGB > 0 {
		config.MinFreeDiskSpaceGB = Conf.TSDB.MinFreeDiskSpaceGB
	}
	if Conf.TSDB.MaxMemoryMB > 0 {
		config.MaxMemoryMB = Conf.TSDB.MaxMemoryMB
	}
	if Conf.TSDB.WriteBufferSize > 0 {
		config.WriteBufferSize = Conf.TSDB.WriteBufferSize
	}
	if Conf.TSDB.WriteBufferFlushInterval > 0 {
		config.WriteBufferFlushInterval = time.Duration(Conf.TSDB.WriteBufferFlushInterval) * time.Second
	}

	if !config.Enabled() {
		log.Println("NEZHA>> TSDB is disabled (tsdb.data_path not configured)")
		if DB != nil {
			return DB.AutoMigrate(model.ServiceHistory{})
		}
		return nil
	}

	TSDBShared = nil
	db, err := openTSDB(config)
	if err != nil {
		if errors.Is(err, tsdb.ErrDiskFull) {
			log.Printf("NEZHA>> Warning: TSDB is unavailable because its disk is full; dashboard and alerts will continue without TSDB writes: %v", err)
			if DB != nil {
				if migrateErr := DB.AutoMigrate(model.ServiceHistory{}); migrateErr != nil {
					log.Printf("NEZHA>> Warning: failed to prepare SQLite service history fallback: %v", migrateErr)
				}
			}
			return nil
		}
		return err
	}
	TSDBShared = db

	log.Println("NEZHA>> TSDB initialized successfully")

	retainSQLiteServiceHistory()

	return nil
}

// retainSQLiteServiceHistory keeps SQLite service history readable after TSDB
// becomes available again.
//
// Rows in service_histories are written either by installations that never
// enabled TSDB or by the disk-full fallback path in InitTSDB. Dropping the
// table as soon as TSDB opens permanently deletes monitoring history that was
// recorded while TSDB was unavailable, so the table is never dropped
// automatically. ServiceSentinel and the history APIs dual-read these rows
// together with TSDB data (see service_history_dualread.go), which makes
// recovery idempotent: restarting any number of times keeps the same rows and
// the same aggregated statistics.
//
// Cleanup stays an explicit operator decision: rows may only be removed after
// they have been exported or verified as no longer needed.
func retainSQLiteServiceHistory() {
	if DB == nil {
		return
	}

	if err := DB.AutoMigrate(model.ServiceHistory{}); err != nil {
		log.Printf("NEZHA>> Warning: failed to prepare SQLite service history table: %v", err)
		return
	}

	var total int64
	if err := DB.Model(&model.ServiceHistory{}).Count(&total).Error; err != nil {
		log.Printf("NEZHA>> Warning: failed to count retained SQLite service history rows: %v", err)
		return
	}
	if total == 0 {
		return
	}

	var fallback int64
	if err := DB.Model(&model.ServiceHistory{}).Where("fallback = ?", true).Count(&fallback).Error; err != nil {
		log.Printf("NEZHA>> Warning: failed to count fallback SQLite service history rows: %v", err)
	}

	log.Printf("NEZHA>> Retaining %d SQLite service history rows (%d written as TSDB fallback); they are read together with TSDB and are never dropped automatically", total, fallback)
}

func TSDBEnabled() bool {
	db := TSDBShared
	return db != nil && !db.IsClosed()
}

// TSDBWritable reports whether newly written samples will actually be persisted
// by TSDB. While VictoriaMetrics is read-only or paused after a disk-full write
// error, queries keep working (TSDBEnabled stays true) but WriteServiceMetrics
// discards new rows; service writers must use this check to fall back to SQLite.
func TSDBWritable() bool {
	db := TSDBShared
	return db != nil && !db.IsClosed() && !tsdbWritesPaused(db)
}

func CloseTSDB() {
	if TSDBShared != nil {
		TSDBShared.Close()
	}
}
