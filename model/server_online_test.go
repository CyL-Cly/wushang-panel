package model

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// Regression: listServer returns RuntimeCopy results which are serialized
// through Server.MarshalJSON. Marshaling must keep the snapshot's Online flag
// instead of re-deriving it from the copy's empty runtime holder.
func TestRuntimeCopyMarshalsOnline(t *testing.T) {
	server := &Server{Common: Common{ID: 3}, Name: "online-box"}
	InitServer(server)
	lease := server.AttachStateStream(runtimeOwnershipStream{})
	defer server.ClearStateStreamIfCurrent(lease)

	copied := server.RuntimeCopy(server.RuntimeSnapshot())
	require.True(t, copied.Online)

	body, err := json.Marshal(copied)
	require.NoError(t, err)
	var decoded struct {
		Online bool `json:"online"`
	}
	require.NoError(t, json.Unmarshal(body, &decoded))
	require.True(t, decoded.Online, "runtime copy must marshal online=true while the agent session is attached")
}

func TestServerIsOnlineFollowsStateStream(t *testing.T) {
	server := &Server{Common: Common{ID: 1}}
	InitServer(server)

	require.False(t, server.IsOnline(), "server without an agent session must be offline")
	require.False(t, server.RuntimeSnapshot().Online)

	lease := server.AttachStateStream(runtimeOwnershipStream{})
	require.True(t, server.IsOnline(), "attaching the state stream means online")
	require.True(t, server.RuntimeSnapshot().Online)
	require.True(t, lease.UpdateState(&HostState{CPU: 1}, time.Now()))

	require.True(t, server.ClearStateStreamIfCurrent(lease))
	require.False(t, server.IsOnline(), "clearing the state stream means offline")
	require.False(t, server.RuntimeSnapshot().Online)
	require.False(t, server.RuntimeCopy(server.RuntimeSnapshot()).Online)
}

func TestServerIsOnlineIgnoresSupersededLease(t *testing.T) {
	server := &Server{Common: Common{ID: 2}}
	InitServer(server)

	old := server.AttachStateStream(runtimeOwnershipStream{})
	replacement := server.AttachStateStream(runtimeOwnershipStream{})

	// 旧会话被顶替后不能再把状态改成离线。
	require.False(t, server.ClearStateStreamIfCurrent(old))
	require.True(t, server.IsOnline())

	require.True(t, server.ClearStateStreamIfCurrent(replacement))
	require.False(t, server.IsOnline())
}
