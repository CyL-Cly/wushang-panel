package controller

import "testing"

func TestServerStatusHubPublishesToSubscribers(t *testing.T) {
	hub := &serverStatusHub{subs: make(map[uint64]chan []ServerStatusChange)}

	id, changes := hub.subscribe()
	hub.publish(ServerStatusChange{ID: 7, Online: true})

	select {
	case batch := <-changes:
		if len(batch) != 1 || batch[0].ID != 7 || !batch[0].Online {
			t.Fatalf("unexpected batch: %+v", batch)
		}
	default:
		t.Fatal("subscriber received nothing")
	}

	hub.unsubscribe(id)
	if _, ok := <-changes; ok {
		t.Fatal("channel must be closed after unsubscribe")
	}
}

func TestServerStatusHubDropsWhenSubscriberIsFull(t *testing.T) {
	hub := &serverStatusHub{subs: make(map[uint64]chan []ServerStatusChange)}

	_, changes := hub.subscribe()
	for i := 0; i < 64; i++ {
		hub.publish(ServerStatusChange{ID: uint64(i), Online: true})
	}

	// 缓冲区满了就丢弃，不能阻塞发布方；下一帧快照会纠正状态。
	if len(changes) != 32 {
		t.Fatalf("buffered %d changes, want 32", len(changes))
	}
}

func TestNewServerStatusFrameMarksType(t *testing.T) {
	frame := newServerStatusFrame([]ServerStatusChange{{ID: 3, Online: false}})
	if frame.Type != serverStatusFrameType {
		t.Fatalf("frame type = %q, want %q", frame.Type, serverStatusFrameType)
	}
	if frame.Now <= 0 || len(frame.Changes) != 1 {
		t.Fatalf("unexpected frame: %+v", frame)
	}
}
