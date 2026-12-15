package watchdog

import (
	"context"
	"log"
	"strings"
	"time"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/dockerapi"
)

// Orphan container reaping.
//
// The agent only ever creates containers named fp-<profileID> with
// labels fp.managed-by=veltab and fp.profile=<profileID>. Anything
// matching that ownership rule whose profile no longer exists is an
// orphan: a leftover from a crashed create, a manual probe, or a
// profile deleted while the daemon was unreachable. Orphans are
// not cosmetic — a wedged leftover container once stalled the
// node's whole Docker daemon (see ADR-0018).
//
// Ownership rule (both legs are ours; anything else on the host is
// never touched):
//   - label fp.managed-by=veltab, or
//   - name with the fp- prefix (catches label-less containers
//     started by hand with our naming, e.g. probe containers).
//
// The profile a container belongs to is its fp.profile label, or
// the name suffix after fp- when the label is absent.

const (
	// orphanGrace gives a just-created container time to become
	// visible in the profile store before it can be judged an
	// orphan. Real create/sync skew is seconds; an hour is far
	// beyond it while still clearing junk the same day.
	orphanGrace = time.Hour
	// orphanSweepEvery is how often Run reconciles containers
	// against the profile set (in watchdog ticks of one minute).
	orphanSweepEvery = 10
	// orphanMaxRemovals caps deletions per sweep so a pathological
	// backlog drains gradually instead of hammering the daemon.
	orphanMaxRemovals = 10
)

// Per-call Docker timeouts for the sweep (vars so tests can
// shrink them).
var (
	orphanListTimeout   = 20 * time.Second
	orphanRemoveTimeout = 30 * time.Second
)

// containerAdmin is the slice of the Docker client the reaper
// needs; *dockerapi.Client satisfies it.
type containerAdmin interface {
	ListContainers(ctx context.Context, labels map[string]string) (map[string]*dockerapi.ContainerInfo, error)
	Remove(ctx context.Context, name string) error
}

// orphanTracker remembers when each orphan candidate was first
// seen, across sweeps. A candidate becomes removable once it has
// been orphaned continuously for orphanGrace; its Docker creation
// time anchors the wait across agent restarts so a restart neither
// instantly condemns a fresh container nor grants a long-dead one
// a fresh hour.
type orphanTracker struct {
	firstSeen map[string]time.Time
}

func newOrphanTracker() *orphanTracker {
	return &orphanTracker{firstSeen: map[string]time.Time{}}
}

// classifyOrphan reports whether the named container is an orphan
// candidate at now, and whether it is past its grace period. The
// second return value is meaningful only when the first is true.
func (t *orphanTracker) classify(name string, info *dockerapi.ContainerInfo,
	managed map[string]struct{}, now time.Time) (orphan bool, removable bool) {
	profileID, ours := containerProfileID(name, info)
	if !ours {
		delete(t.firstSeen, name)
		return false, false
	}
	if _, ok := managed[profileID]; ok {
		delete(t.firstSeen, name)
		return false, false
	}
	since, seen := t.firstSeen[name]
	if !seen {
		since = now
		if !info.CreatedAt.IsZero() && info.CreatedAt.Before(now) {
			since = info.CreatedAt
		}
		t.firstSeen[name] = since
	}
	return true, now.Sub(since) >= orphanGrace
}

// forget drops tracking for containers that no longer exist.
func (t *orphanTracker) forget(existing map[string]*dockerapi.ContainerInfo) {
	for name := range t.firstSeen {
		if _, ok := existing[name]; !ok {
			delete(t.firstSeen, name)
		}
	}
}

// containerProfileID extracts the owning profile ID from a
// container's label or name and reports whether the container is
// ours at all under the ownership rule above.
func containerProfileID(name string, info *dockerapi.ContainerInfo) (string, bool) {
	if info != nil && len(info.Labels) > 0 {
		if id := info.Labels["fp.profile"]; id != "" {
			return id, true
		}
		if info.Labels["fp.managed-by"] == "veltab" {
			// Ours by label but no profile label: fall through to
			// the name, which carries the ID for our containers.
			if id, ok := strings.CutPrefix(name, "fp-"); ok && id != "" {
				return id, true
			}
			return "", true // ours, owned by no profile: orphan
		}
	}
	if id, ok := strings.CutPrefix(name, "fp-"); ok && id != "" {
		return id, true
	}
	return "", false
}

// sweepOrphans lists every container on the host (unfiltered: the
// label-less leftovers are exactly the ones a label filter would
// miss), reconciles against the managed profile ID set, and
// removes orphans past their grace period. Every Docker call runs
// under its own timeout; a hung daemon degrades the sweep to a log
// line, never a stuck watchdog.
func sweepOrphans(ctx context.Context, docker containerAdmin, tracker *orphanTracker,
	managed map[string]struct{}, auditLog *audit.Log, now time.Time) {
	listCtx, cancel := context.WithTimeout(ctx, orphanListTimeout)
	containers, err := docker.ListContainers(listCtx, nil)
	cancel()
	if err != nil {
		log.Printf("orphan sweep: list containers: %v", err)
		return
	}
	tracker.forget(containers)
	removed := 0
	for name, info := range containers {
		orphan, removable := tracker.classify(name, info, managed, now)
		if !orphan {
			continue
		}
		if !removable {
			log.Printf("orphan sweep: container %s is orphaned, awaiting grace period", name)
			continue
		}
		if removed >= orphanMaxRemovals {
			continue
		}
		rmCtx, rmCancel := context.WithTimeout(ctx, orphanRemoveTimeout)
		err := docker.Remove(rmCtx, name)
		rmCancel()
		if err != nil {
			// Report and retry next sweep; never block on it.
			log.Printf("orphan sweep: remove %s failed: %v", name, err)
			continue
		}
		removed++
		delete(tracker.firstSeen, name)
		log.Printf("orphan sweep: removed orphan container %s", name)
		if auditLog != nil {
			auditLog.Record("system", "orphan_container_removed",
				map[string]any{"container": name})
		}
	}
}
