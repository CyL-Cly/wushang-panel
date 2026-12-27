package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"embed"
	"errors"
	"flag"
	"fmt"
	"golang.org/x/crypto/bcrypt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"

	"github.com/ory/graceful"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/cmd/dashboard/controller"
	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/pkg/geoip"
	"github.com/CyL-Cly/wushang-panel/pkg/idcodec"
	"github.com/CyL-Cly/wushang-panel/pkg/utils"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

type DashboardCliParam struct {
	Version          bool
	ConfigFile       string
	DatabaseLocation string
}

var (
	dashboardCliParam DashboardCliParam
	//go:embed all:admin-dist all:user-dist
	frontendDist embed.FS
)

func initSystem(bus chan<- *model.Service) error {
	var usersCount int64
	if err := singleton.DB.Model(&model.User{}).Count(&usersCount).Error; err != nil {
		return err
	}
	if usersCount != 1 {
		return errors.New("expected exactly one administrator; run -init first")
	}
	var admin model.User
	if err := singleton.DB.First(&admin).Error; err != nil || !admin.Role.IsAdmin() {
		return errors.New("missing administrator")
	}
	if err := singleton.DB.Model(&model.Operation{}).Where("status=?", "pending").Update("status", "unknown").Error; err != nil {
		return err
	}
	if err := singleton.LoadSingleton(bus); err != nil {
		return err
	}

	if _, err := singleton.CronShared.AddFunc("0 30 3 * * *", singleton.CleanMonitorHistory); err != nil {
		return err
	}

	if _, err := singleton.CronShared.AddFunc("0 0 * * * *", func() { singleton.RecordTransferHourlyUsage() }); err != nil {
		return err
	}

	// 在线会话兜底清扫：状态流异常断开（失联）时由这里关闭进行中的会话
	if _, err := singleton.CronShared.AddFunc("@every 30s", singleton.SweepOnlineSessions); err != nil {
		return err
	}

	// 在线会话保留清理：超出后台设置的统计窗口后删除
	if _, err := singleton.CronShared.AddFunc("0 30 4 * * *", singleton.PruneOnlineSessions); err != nil {
		return err
	}

	// OpenWrt 仪表盘保留清理：会话与缺失记录跟随同一统计窗口，设备档案长期保留
	if _, err := singleton.CronShared.AddFunc("0 35 4 * * *", singleton.PruneOpenWrt); err != nil {
		return err
	}

	if _, err := singleton.CronShared.AddFunc("0 40 4 * * *", func() {
		if err := singleton.DB.Where("at < ?", time.Now().AddDate(0, 0, -30).Unix()).Delete(&model.SSHLogin{}).Error; err != nil {
			log.Printf("清理 SSH 登录记录失败: %v", err)
		}
	}); err != nil {
		return err
	}
	if _, err := singleton.CronShared.AddFunc("0 15 4 * * 0", func() {
		go func() {
			if _, err := geoip.Refresh(context.Background()); err != nil {
				if !errors.Is(err, geoip.ErrAlreadyUpdating) {
					log.Printf("NEZHA>> GeoIP scheduled refresh failed: %v", err)
				}
				return
			}
			if n := controller.RefreshServerGeoIP(); n > 0 {
				log.Printf("NEZHA>> GeoIP scheduled refresh updated %d server(s)", n)
			}
		}()
	}); err != nil {
		return err
	}
	if err := singleton.StartJWTSessionGC(); err != nil {
		return err
	}
	return nil
}

func initIDCodec() error {
	return idcodec.Init([]byte(singleton.Conf.JWTSecretKey))
}

// checkpointSQLiteOnShutdown 在后台写者排空后执行 TRUNCATE checkpoint，将
// sqlite.db-wal 内容回写并截断 WAL。放在独立 goroutine 并设硬超时，避免慢读者
// 或残留后台写事务把进程退出卡死（busy_timeout 可达 10s，长于优雅停机预算）。
func checkpointSQLiteOnShutdown(db *gorm.DB) error {
	if db == nil {
		return nil
	}
	const timeout = 3 * time.Second
	done := make(chan error, 1)
	go func() {
		done <- singleton.CheckpointSQLite(db, "TRUNCATE")
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case err := <-done:
		return err
	case <-timer.C:
		return fmt.Errorf("WAL TRUNCATE checkpoint timed out after %s: %w", timeout, context.DeadlineExceeded)
	}
}

// startPeriodicWALCheckpoint 按 interval 周期执行非阻塞 PASSIVE checkpoint。
// ctx 取消后 goroutine 退出并关闭返回的 done channel；PASSIVE 不等待慢读者，
// 不会在读写高峰期阻塞业务请求。interval <= 0 时回退到 5 分钟。
func startPeriodicWALCheckpoint(ctx context.Context, db *gorm.DB, interval time.Duration) <-chan struct{} {
	done := make(chan struct{})
	if interval <= 0 {
		interval = 5 * time.Minute
	}
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if db == nil {
					continue
				}
				if err := singleton.CheckpointSQLite(db, "PASSIVE"); err != nil {
					log.Printf("NEZHA>> Periodic WAL PASSIVE checkpoint failed: %v", err)
				}
			}
		}
	}()
	return done
}

func main() {
	flag.BoolVar(&dashboardCliParam.Version, "v", false, "查看当前版本号")
	flag.StringVar(&dashboardCliParam.ConfigFile, "c", "data-v2/config.yaml", "配置文件路径")
	flag.StringVar(&dashboardCliParam.DatabaseLocation, "db", "data-v2/sqlite.db", "Sqlite3数据库文件路径")
	initName := flag.String("init", "", "initialize administrator using password from stdin")
	source := flag.String("migrate-from", "", "offline legacy data directory (preview by default)")
	destination := flag.String("migrate-to", "data-v2", "new, non-existent data directory")
	apply := flag.Bool("apply", false, "apply reviewed offline migration")
	adminID := flag.Uint64("admin-id", 0, "administrator to retain")
	flag.Parse()
	if *source != "" {
		if err := migrate(*source, *destination, *adminID, *apply); err != nil {
			log.Fatal(err)
		}
		return
	}

	if dashboardCliParam.Version {
		fmt.Println(singleton.Version)
		os.Exit(0)
	}

	serviceSentinelDispatchBus := make(chan *model.Service)
	if err := utils.FirstError(singleton.InitFrontendTemplates,
		func() error { return singleton.InitConfigFromPath(dashboardCliParam.ConfigFile) },
		initIDCodec,
		singleton.InitTimezoneAndCache,
		func() error {
			if singleton.Conf.Memory.GoMemLimitMB > 0 {
				debug.SetMemoryLimit(singleton.Conf.Memory.GoMemLimitMB * 1024 * 1024)
				log.Printf("NEZHA>> Go memory limit set to %d MB", singleton.Conf.Memory.GoMemLimitMB)
			}
			return nil
		},
		func() error { return singleton.InitDBFromPath(dashboardCliParam.DatabaseLocation) },
		func() error {
			if *initName != "" {
				if len(*initName) > 96 || strings.TrimSpace(*initName) == "" {
					return errors.New("invalid administrator name")
				}
				var n int64
				if err := singleton.DB.Model(&model.User{}).Count(&n).Error; err != nil || n != 0 {
					return errors.New("database is not empty")
				}
				fmt.Fprintln(os.Stderr, "New password (12-72 bytes):")
				r := bufio.NewScanner(os.Stdin)
				if !r.Scan() || len(r.Bytes()) < 12 {
					return errors.New("password too short")
				}
				hash, e := bcrypt.GenerateFromPassword(r.Bytes(), bcrypt.DefaultCost)
				if e != nil {
					return e
				}
				if e = singleton.DB.Create(&model.User{Username: *initName, Password: string(hash), Role: model.RoleAdmin}).Error; e != nil {
					return e
				}
				os.Exit(0)
			}
			if singleton.Conf.TSDB.DataPath == "" {
				singleton.Conf.TSDB.DataPath = filepath.Join(filepath.Dir(dashboardCliParam.DatabaseLocation), "metrics-v2")
			}
			return singleton.InitTSDB()
		},
		func() error { return initSystem(serviceSentinelDispatchBus) }); err != nil {
		log.Fatal(err)
	}

	l, err := net.Listen("tcp", dashboardListenerAddress(singleton.Conf.ListenHost, singleton.Conf.ListenPort))
	if err != nil {
		log.Fatal(err)
	}
	singleton.CleanMonitorHistory()
	go controller.DispatchProbes(serviceSentinelDispatchBus)
	go singleton.AlertSentinelStart()
	regionDir := filepath.Join(filepath.Dir(dashboardCliParam.DatabaseLocation), "ip2region")
	singleton.InitRegions(regionDir, func() {
		if n := controller.RefreshServerGeoIP(); n > 0 {
			log.Printf("NEZHA>> Region DB ready, updated %d server(s)", n)
		}
	})
	singleton.StartSSHAnalysis(regionDir)
	geoip.Init(filepath.Join(filepath.Dir(dashboardCliParam.DatabaseLocation), "geoip"), func() {
		if n := controller.RefreshServerGeoIP(); n > 0 {
			log.Printf("NEZHA>> GeoIP ready, updated %d server(s)", n)
		}
	})

	walCheckpointCtx, cancelWALCheckpoint := context.WithCancel(context.Background())
	walCheckpointDone := startPeriodicWALCheckpoint(walCheckpointCtx, singleton.DB, 5*time.Minute)
	var stopWALCheckpointOnce sync.Once
	stopPeriodicWALCheckpoint := func() {
		stopWALCheckpointOnce.Do(func() {
			cancelWALCheckpoint()
			select {
			case <-walCheckpointDone:
			case <-time.After(3 * time.Second):
				log.Printf("NEZHA>> Periodic WAL checkpoint stop timed out")
			}
		})
	}
	defer stopPeriodicWALCheckpoint()

	muxHandler := controller.ServeWeb(frontendDist)
	controller.InitUpgrader()
	muxServerHTTP := newDashboardHTTPServer(muxHandler)

	muxServerHTTP.Protocols = new(http.Protocols)
	muxServerHTTP.Protocols.SetHTTP1(true)

	var muxServerHTTPS *http.Server
	if singleton.Conf.HTTPS.ListenPort != 0 {
		muxServerHTTPS = &http.Server{
			ReadHeaderTimeout: dashboardReadHeaderTimeout,
			Addr:              dashboardListenerAddress(singleton.Conf.ListenHost, singleton.Conf.HTTPS.ListenPort),
			Handler:           muxHandler,
			TLSConfig: &tls.Config{
				MinVersion: tls.VersionTLS12,
			},
		}
	}

	errChan := make(chan error, 2)
	errHTTPS := errors.New("error from https server")

	if err := graceful.Graceful(func() error {
		log.Printf("NEZHA>> Dashboard::START ON %s:%d", singleton.Conf.ListenHost, singleton.Conf.ListenPort)
		if singleton.Conf.HTTPS.ListenPort != 0 {
			go func() {
				errChan <- muxServerHTTPS.ListenAndServeTLS(singleton.Conf.HTTPS.TLSCertPath, singleton.Conf.HTTPS.TLSKeyPath)
			}()
			log.Printf("NEZHA>> Dashboard::START ON %s:%d", singleton.Conf.ListenHost, singleton.Conf.HTTPS.ListenPort)
		}
		go func() {
			errChan <- muxServerHTTP.Serve(l)
		}()
		return <-errChan
	}, func(c context.Context) error {
		log.Println("NEZHA>> Graceful::START")
		// 先停止并等待周期 PASSIVE checkpoint 退出，确保不会在后台写者排空或
		// 最终 TRUNCATE checkpoint 期间再发起新的 checkpoint。
		stopPeriodicWALCheckpoint()
		controller.CloseGateway()
		if singleton.CronShared != nil {
			// Stop cron DB writers (online sweep, prune, monitor cleanup) and wait for
			// in-flight jobs to finish, bounded by the graceful shutdown context.
			cronDone := make(chan struct{})
			go func() {
				singleton.CronShared.Close()
				close(cronDone)
			}()
			select {
			case <-cronDone:
			case <-c.Done():
				log.Printf("NEZHA>> Graceful cron drain interrupted: %v", c.Err())
			}
		}
		singleton.RecordTransferHourlyUsage()
		singleton.CloseTSDB()
		log.Println("NEZHA>> Graceful::END")
		var err error
		if muxServerHTTPS != nil {
			err = muxServerHTTPS.Shutdown(c)
		}
		httpErr := muxServerHTTP.Shutdown(c)
		// HTTP/WS 与 cron 写者已停止（或超时）后再 checkpoint；失败仅记录日志，不影响退出。
		if ckErr := checkpointSQLiteOnShutdown(singleton.DB); ckErr != nil {
			log.Printf("NEZHA>> Graceful WAL checkpoint failed: %v", ckErr)
		}
		return errors.Join(httpErr, utils.IfOr(err != nil, utils.NewWrapError(errHTTPS, err), nil))
	}); err != nil {
		log.Printf("NEZHA>> ERROR: %v", err)
		var wrapError *utils.WrapError
		if errors.As(err, &wrapError) {
			log.Printf("NEZHA>> ERROR HTTPS: %v", wrapError.Unwrap())
		}
	}

}
