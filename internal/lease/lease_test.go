package lease

import (
	"testing"
	"time"
)

func TestLeaseLifecycle(t *testing.T) {
	m := NewManager()
	if got := m.State("p1").Controller; got != Idle {
		t.Fatalf("initial controller = %s, want idle", got)
	}
	m.AutomationSeen("p1")
	if got := m.State("p1").Controller; got != Automation {
		t.Fatalf("after automation = %s, want automation", got)
	}
	dropped := false
	m.OnHumanAcquire = func(string) { dropped = true }
	m.Acquire("p1", "alice")
	if !dropped {
		t.Fatal("human acquire should drop automation connections")
	}
	if got := m.HumanLease("p1"); got != "alice" {
		t.Fatalf("lease holder = %q, want alice", got)
	}
	m.Release("p1", "bob", false)
	if got := m.HumanLease("p1"); got != "alice" {
		t.Fatal("non-holder release must not drop lease")
	}
	m.Release("p1", "alice", false)
	if got := m.HumanLease("p1"); got != "" {
		t.Fatal("holder release should drop lease")
	}
}

func TestWatchHeartbeatRegistersAndExpires(t *testing.T) {
	m := NewManager()
	m.Watch("p1", "alice")
	if got := m.State("p1").Viewers; got != 1 {
		t.Fatalf("viewers after watch = %d, want 1", got)
	}
	// Refresh from the same watcher must not inflate the count.
	m.Watch("p1", "alice")
	m.Watch("p1", "bob")
	if got := m.State("p1").Viewers; got != 2 {
		t.Fatalf("viewers after refresh + second watcher = %d, want 2", got)
	}
	// Expired watchers fall out of the count.
	m.mu.Lock()
	for watcher := range m.entries["p1"].watchers {
		m.entries["p1"].watchers[watcher] = time.Now().Add(-time.Second)
	}
	m.mu.Unlock()
	if got := m.State("p1").Viewers; got != 0 {
		t.Fatalf("viewers after expiry = %d, want 0", got)
	}
	// Watch presence never takes the control lease.
	if got := m.State("p1").Controller; got == Human {
		t.Fatal("watch heartbeat must not acquire the human lease")
	}
	// Connection-tracked viewers and heartbeat watchers add up.
	m.ViewerJoined("p1")
	m.Watch("p1", "carol")
	if got := m.State("p1").Viewers; got != 2 {
		t.Fatalf("viewers combined = %d, want 2", got)
	}
}
