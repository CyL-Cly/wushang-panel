package controller

import (
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/sqlite"
	"gorm.io/gorm"

	"github.com/CyL-Cly/wushang-panel/model"
	"github.com/CyL-Cly/wushang-panel/service/singleton"
)

type wsServerStreamEnv struct {
	web     *httptest.Server
	wsURL   string
	user    *model.User
	keyID   string
	timings wsStreamTimings
}

func newWSServerStreamEnv(t *testing.T, timings wsStreamTimings, withUser bool) *wsServerStreamEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)

	origDB := singleton.DB
	origConf := singleton.Conf
	origServers := singleton.ServerShared
	origUpgrader := upgrader

	db, err := gorm.Open(sqlite.Open(filepath.Join(t.TempDir(), "ws.db")), &gorm.Config{})
	require.NoError(t, err)
	sqlDB, err := db.DB()
	require.NoError(t, err)
	sqlDB.SetMaxOpenConns(1)
	require.NoError(t, db.AutoMigrate(&model.User{}, &model.JWTSession{}, &model.Server{}))
	singleton.DB = db
	singleton.Conf = &singleton.ConfigClass{Config: &model.Config{JWTTimeout: 1}}

	env := &wsServerStreamEnv{
		keyID:   "ws-stream-session-key",
		timings: timings,
	}
	if withUser {
		env.user = &model.User{
			Common:       model.Common{ID: 100},
			Username:     "ws-admin",
			Role:         model.RoleAdmin,
			TokenVersion: 7,
		}
		require.NoError(t, db.Create(env.user).Error)
		require.NoError(t, db.Create(&model.JWTSession{
			KeyID:        env.keyID,
			UserID:       env.user.ID,
			TokenVersion: env.user.TokenVersion,
			ExpiresAt:    time.Now().Add(time.Hour),
		}).Error)
	}

	singleton.ServerShared = singleton.NewServerClass()
	InitUpgrader()

	r := gin.New()
	r.GET("/ws/server", func(c *gin.Context) {
		if env.user != nil {
			c.Set(model.CtxKeyAuthorizedUser, env.user)
			c.Set(jwtClaimKeyID, env.keyID)
		}
		commonHandler(func(c *gin.Context) (any, error) {
			return serverStreamWithTimings(c, env.timings)
		})(c)
	})
	env.web = httptest.NewServer(r)
	env.wsURL = "ws" + strings.TrimPrefix(env.web.URL, "http") + "/ws/server"

	t.Cleanup(func() {
		env.web.Close()
		_ = sqlDB.Close()
		singleton.DB = origDB
		singleton.Conf = origConf
		singleton.ServerShared = origServers
		upgrader = origUpgrader
	})
	return env
}

func (env *wsServerStreamEnv) dial(t *testing.T) *websocket.Conn {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(env.wsURL, nil)
	require.NoError(t, err)
	return conn
}

func wsSubscriptionCount() int {
	serverStatus.mu.Lock()
	defer serverStatus.mu.Unlock()
	return len(serverStatus.subs)
}

func requireWSStreamCleanedUp(t *testing.T, baseOnline, baseSubs int) {
	t.Helper()
	require.Eventually(t, func() bool {
		return singleton.GetOnlineUserCount() == baseOnline && wsSubscriptionCount() == baseSubs
	}, 3*time.Second, 20*time.Millisecond,
		fmt.Sprintf("expected online users=%d and subscriptions=%d, got users=%d subs=%d",
			baseOnline, baseSubs, singleton.GetOnlineUserCount(), wsSubscriptionCount()))
}

func requireClientClosedByServer(t *testing.T, conn *websocket.Conn, timeout time.Duration) {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(timeout))
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			return
		}
	}
}

func TestWSServerStreamRevalidatesRevocationExpiryAndTokenVersion(t *testing.T) {
	timings := wsStreamTimings{
		revalidateEvery: 40 * time.Millisecond,
		snapshotEvery:   30 * time.Millisecond,
		pingEvery:       10,
		readTimeout:     3 * time.Second,
		writeTimeout:    time.Second,
	}

	cases := []struct {
		name   string
		mutate func(t *testing.T, env *wsServerStreamEnv)
	}{
		{
			name: "revoked_at set on open connection",
			mutate: func(t *testing.T, env *wsServerStreamEnv) {
				require.NoError(t, singleton.DB.Model(&model.JWTSession{}).
					Where("key_id = ?", env.keyID).Update("revoked_at", time.Now()).Error)
			},
		},
		{
			name: "expires_at moved into past on open connection",
			mutate: func(t *testing.T, env *wsServerStreamEnv) {
				require.NoError(t, singleton.DB.Model(&model.JWTSession{}).
					Where("key_id = ?", env.keyID).Update("expires_at", time.Now().Add(-time.Minute)).Error)
			},
		},
		{
			name: "token_version rotated",
			mutate: func(t *testing.T, env *wsServerStreamEnv) {
				require.NoError(t, singleton.DB.Model(&model.User{}).
					Where("id = ?", 100).Update("token_version", 99).Error)
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := newWSServerStreamEnv(t, timings, true)
			baseOnline := singleton.GetOnlineUserCount()
			baseSubs := wsSubscriptionCount()

			conn := env.dial(t)
			defer conn.Close()

			_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
			_, _, err := conn.ReadMessage()
			require.NoError(t, err, "stream must be established and send its initial snapshot")
			require.Equal(t, baseOnline+1, singleton.GetOnlineUserCount())

			tc.mutate(t, env)
			// Also verify client sees the connection close (not just bookkeeping removal).
			requireClientClosedByServer(t, conn, 3*time.Second)
			requireWSStreamCleanedUp(t, baseOnline, baseSubs)
		})
	}
}

func TestWSSessionStillValidGuestAndMyWebBinding(t *testing.T) {
	cleanup := setupJWTSessionTest(t)
	defer cleanup()

	require.True(t, sessionStillValid("", 0, false), "anonymous guest stream has no session row")
	require.False(t, sessionStillValid("", 100, false), "authenticated user without keyID must not use guest bypass")
	require.False(t, sessionStillValid("", 0, true), "admin stream without keyID must not use guest bypass")

	now := time.Now()
	require.NoError(t, singleton.DB.Create(&model.JWTSession{
		KeyID:        "myweb-key",
		UserID:       100,
		TokenVersion: 7,
		ExpiresAt:    now.Add(time.Hour),
		MyWebSubject: "subject-a",
	}).Error)
	t.Setenv("WUSHANG_MYWEB_SUBJECT", "subject-b")
	require.False(t, sessionStillValid("myweb-key", 100, false), "session subject mismatch must be rejected")
	t.Setenv("WUSHANG_MYWEB_SUBJECT", "subject-a")
	require.True(t, sessionStillValid("myweb-key", 100, false))

	origDB := singleton.DB
	singleton.DB = nil
	require.False(t, sessionStillValid("myweb-key", 100, false), "nil DB cannot validate a session")
	singleton.DB = origDB
}

func TestWSServerStreamReadLoopDetectsDisconnectAndHandlesPong(t *testing.T) {
	t.Run("peer close detected immediately by read loop", func(t *testing.T) {
		// Read timeout is 10s: cleanup within 3s proves the read loop observed
		// EOF/close rather than waiting for the read deadline.
		env := newWSServerStreamEnv(t, wsStreamTimings{
			revalidateEvery: 5 * time.Second,
			snapshotEvery:   200 * time.Millisecond,
			pingEvery:       20,
			readTimeout:     10 * time.Second,
			writeTimeout:    time.Second,
		}, false)

		baseOnline := singleton.GetOnlineUserCount()
		baseSubs := wsSubscriptionCount()

		conn := env.dial(t)
		_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
		_, _, err := conn.ReadMessage()
		require.NoError(t, err)
		require.Equal(t, baseOnline+1, singleton.GetOnlineUserCount())
		require.Equal(t, baseSubs+1, wsSubscriptionCount())

		// Abrupt close (no close frame) must be caught by ReadMessage in the read loop.
		require.NoError(t, conn.Close())
		requireWSStreamCleanedUp(t, baseOnline, baseSubs)
	})

	t.Run("unresponsive peer never sending pong hits read deadline", func(t *testing.T) {
		env := newWSServerStreamEnv(t, wsStreamTimings{
			revalidateEvery: 5 * time.Second,
			snapshotEvery:   40 * time.Millisecond,
			pingEvery:       1, // ping every 40ms; client never reads so never pongs
			readTimeout:     300 * time.Millisecond,
			writeTimeout:    time.Second,
		}, false)

		baseOnline := singleton.GetOnlineUserCount()
		baseSubs := wsSubscriptionCount()

		conn := env.dial(t)
		defer conn.Close()

		// Deliberately never call ReadMessage on the client: gorilla's PingHandler
		// only runs during client reads, so no Pong ever comes back.
		requireWSStreamCleanedUp(t, baseOnline, baseSubs)
	})

	t.Run("pong responses extend read deadline and keep client alive", func(t *testing.T) {
		env := newWSServerStreamEnv(t, wsStreamTimings{
			revalidateEvery: 5 * time.Second,
			snapshotEvery:   40 * time.Millisecond,
			pingEvery:       1,
			readTimeout:     250 * time.Millisecond,
			writeTimeout:    time.Second,
		}, false)

		baseOnline := singleton.GetOnlineUserCount()
		baseSubs := wsSubscriptionCount()

		conn := env.dial(t)
		done := make(chan struct{})
		go func() {
			defer close(done)
			for {
				// Default PingHandler writes Pong automatically during ReadMessage.
				if _, _, err := conn.ReadMessage(); err != nil {
					return
				}
			}
		}()
		t.Cleanup(func() {
			_ = conn.Close()
			<-done
		})

		// Stay connected for >3x readTimeout: only working Pong handling can do this.
		time.Sleep(900 * time.Millisecond)
		require.Equal(t, baseOnline+1, singleton.GetOnlineUserCount())
		require.Equal(t, baseSubs+1, wsSubscriptionCount())
	})
}

func TestWSServerStreamWriteDeadlineBoundsBlockedSlowReader(t *testing.T) {
	env := newWSServerStreamEnv(t, wsStreamTimings{
		writeTimeout:    40 * time.Millisecond,
		snapshotEvery:   30 * time.Millisecond,
		pingEvery:       1,
		readTimeout:     10 * time.Second,
		revalidateEvery: 5 * time.Second,
	}, true)

	// Every snapshot includes Name (PublicNote is only sent on the first frame),
	// so consecutive snapshots exceed TCP socket buffers when the peer never reads.
	bigName := strings.Repeat("x", 16<<20)
	node := &model.Server{
		Common: model.Common{ID: 77, UserID: 100},
		Name:   bigName,
		UUID:   "big-name-node-77",
	}
	model.InitServer(node)
	singleton.ServerShared.Update(node, node.UUID)

	baseOnline := singleton.GetOnlineUserCount()
	baseSubs := wsSubscriptionCount()

	conn := env.dial(t)
	defer conn.Close()

	// Never read on the client: without SetWriteDeadline the handler goroutine
	// blocks forever in WriteMessage and never removes its OnlineUser/subscription.
	requireWSStreamCleanedUp(t, baseOnline, baseSubs)
}
