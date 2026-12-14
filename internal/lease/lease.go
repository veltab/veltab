// Package lease implements the watch/control model.
//
// Humans mostly watch while AI operates: watch mode is a view-only
// stream that never disturbs automation. Control mode holds a lease
// that drops CDP connections and pauses MCP page operations until
// released or expired.
package lease

import (
	"sync"
	"time"

	"github.com/veltab/veltab/internal/contract"
)

// Controller describes who currently drives a profile.
type Controller string

const (
	Idle       Controller = "idle"
	Automation Controller = "automation"
	Human      Controller = "human"
)

// State is the presence snapshot for one profile.
type State struct {
	Controller     Controller `json:"controller"`
	LeaseHolder    string     `json:"leaseHolder,omitempty"`
	LeaseExpiresAt int64      `json:"leaseExpiresAt,omitempty"`
	// LeaseHeldBySelf is set by the HTTP layer, which knows the
	// caller: true when the holder is the caller themself (e.g.
	// the same user controlling from another window), false when
	// a different identity holds the lease. Nil when unset.
	LeaseHeldBySelf *bool `json:"leaseHeldBySelf,omitempty"`
	Viewers         int   `json:"viewers"`
	CDPConnections  int   `json:"cdpConnections"`
}

type entry struct {
	holder         string
	expiresAt      time.Time
	viewers        int
	cdpConns       int
	watchers       map[string]time.Time
	lastAutomation time.Time
	lastActivity   time.Time
}

// WatcherTTL bounds how long a watch heartbeat keeps a watcher
// registered. The console heartbeats every 60s while the embedded
// player is in watch mode, so 90s tolerates one missed beat before
// the watcher drops out of the viewer count.
const WatcherTTL = 90 * time.Second

// Manager tracks leases and presence for all profiles.
type Manager struct {
	mu      sync.Mutex
	entries map[string]*entry
	// OnHumanAcquire is called to drop automation connections.
	OnHumanAcquire func(profileID string)
}

// NewManager creates an empty lease manager.
func NewManager() *Manager {
	return &Manager{entries: map[string]*entry{}}
}

func (m *Manager) entryFor(id string) *entry {
	e, ok := m.entries[id]
	if !ok {
		e = &entry{lastActivity: time.Now()}
		m.entries[id] = e
	}
	return e
}

// Acquire takes the human control lease for 10 minutes unconditionally.
func (m *Manager) Acquire(id, holder string) {
	_, _ = m.TryAcquire(id, holder, true)
}

// TryAcquire attempts to take the human control lease for 10 minutes.
// When another holder currently owns an active lease and force is false,
// it returns (currentHolder, false) without disturbing the existing lease.
func (m *Manager) TryAcquire(id, holder string, force bool) (string, bool) {
	m.mu.Lock()
	e := m.entryFor(id)
	now := time.Now()
	if !force && e.holder != "" && e.holder != holder && now.Before(e.expiresAt) {
		current := e.holder
		m.mu.Unlock()
		return current, false
	}
	e.holder = holder
	e.expiresAt = now.Add(contract.LeaseMinutes * time.Minute)
	e.lastActivity = now
	cb := m.OnHumanAcquire
	m.mu.Unlock()
	if cb != nil {
		cb(id)
	}
	return holder, true
}

// Heartbeat extends the lease if holder matches.
func (m *Manager) Heartbeat(id, holder string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entryFor(id)
	if e.holder == holder {
		e.expiresAt = time.Now().Add(contract.LeaseMinutes * time.Minute)
	}
}

// Release drops the lease if holder matches or force is true.
func (m *Manager) Release(id, holder string, force bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entryFor(id)
	if force || e.holder == holder {
		e.holder = ""
		e.expiresAt = time.Time{}
	}
}

// HumanLease returns the active holder, or "" if none.
func (m *Manager) HumanLease(id string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entryFor(id)
	if e.holder != "" && time.Now().Before(e.expiresAt) {
		return e.holder
	}
	e.holder = ""
	return ""
}

// Touch records user-visible activity for idle auto-stop.
func (m *Manager) Touch(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.entryFor(id).lastActivity = time.Now()
}

// LastActivity returns the last activity time.
func (m *Manager) LastActivity(id string) time.Time {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.entryFor(id).lastActivity
}

// AutomationSeen records MCP/CDP automation activity.
func (m *Manager) AutomationSeen(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entryFor(id)
	e.lastAutomation = time.Now()
	e.lastActivity = time.Now()
}

// Watch registers or refreshes a watcher heartbeat (the embedded
// player's watch mode). Watchers are keyed by identity: repeated
// heartbeats from the same watcher refresh its expiry instead of
// inflating the count, and a watcher that stops heartbeating falls
// out of State().Viewers once WatcherTTL passes. Mirrors the Cloud
// lease watch() semantics so both editions report the same viewer
// count for the same client behavior.
func (m *Manager) Watch(id, watcher string) {
	if watcher == "" {
		watcher = "anonymous"
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entryFor(id)
	if e.watchers == nil {
		e.watchers = map[string]time.Time{}
	}
	e.watchers[watcher] = time.Now().Add(WatcherTTL)
	e.lastActivity = time.Now()
}

// pruneWatchers drops expired watchers and returns the live count.
// Caller must hold m.mu.
func (e *entry) pruneWatchers(now time.Time) int {
	for watcher, expires := range e.watchers {
		if !now.Before(expires) {
			delete(e.watchers, watcher)
		}
	}
	return len(e.watchers)
}

// ViewerJoined/ViewerLeft track watch connections.
func (m *Manager) ViewerJoined(id string) { m.addViewer(id, 1) }
func (m *Manager) ViewerLeft(id string)   { m.addViewer(id, -1) }

func (m *Manager) addViewer(id string, delta int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entryFor(id)
	e.viewers += delta
	if e.viewers < 0 {
		e.viewers = 0
	}
	e.lastActivity = time.Now()
}

// CDPJoined/CDPLeft track automation connections.
func (m *Manager) CDPJoined(id string) { m.addCDP(id, 1) }
func (m *Manager) CDPLeft(id string)   { m.addCDP(id, -1) }

func (m *Manager) addCDP(id string, delta int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entryFor(id)
	e.cdpConns += delta
	if e.cdpConns < 0 {
		e.cdpConns = 0
	}
	e.lastAutomation = time.Now()
	e.lastActivity = time.Now()
}

// State returns the presence snapshot for a profile.
func (m *Manager) State(id string) State {
	m.mu.Lock()
	defer m.mu.Unlock()
	e := m.entryFor(id)
	now := time.Now()
	holder := ""
	if e.holder != "" && now.Before(e.expiresAt) {
		holder = e.holder
	} else {
		e.holder = ""
	}
	st := State{Viewers: e.viewers + e.pruneWatchers(now), CDPConnections: e.cdpConns}
	switch {
	case holder != "":
		st.Controller = Human
		st.LeaseHolder = holder
		st.LeaseExpiresAt = e.expiresAt.UnixMilli()
	case e.cdpConns > 0 || now.Sub(e.lastAutomation) < time.Minute:
		st.Controller = Automation
	default:
		st.Controller = Idle
	}
	return st
}

// Delete removes lease tracking state for a deleted profile.
func (m *Manager) Delete(id string) {
	m.mu.Lock()
	delete(m.entries, id)
	m.mu.Unlock()
}
