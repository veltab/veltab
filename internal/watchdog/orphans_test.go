package watchdog

import (
	"context"
	"testing"
	"time"

	"github.com/veltab/veltab/internal/dockerapi"
)

func info(created time.Time, labels map[string]string) *dockerapi.ContainerInfo {
	return &dockerapi.ContainerInfo{CreatedAt: created, Labels: labels}
}

func TestClassifyOrphanStates(t *testing.T) {
	now := time.Now()
	managed := map[string]struct{}{"abc123": {}}
	tr := newOrphanTracker()

	// In management: labeled container of an existing profile.
	orphan, removable := tr.classify("fp-abc123",
		info(now, map[string]string{"fp.managed-by": "veltab", "fp.profile": "abc123"}),
		managed, now)
	if orphan || removable {
		t.Fatalf("managed container classified orphan=%v removable=%v", orphan, removable)
	}

	// Within grace: profile gone, container just created.
	orphan, removable = tr.classify("fp-gone1",
		info(now, map[string]string{"fp.managed-by": "veltab", "fp.profile": "gone1"}),
		managed, now)
	if !orphan || removable {
		t.Fatalf("fresh orphan classified orphan=%v removable=%v, want true/false", orphan, removable)
	}

	// Still within grace on a later sweep.
	orphan, removable = tr.classify("fp-gone1",
		info(now, map[string]string{"fp.managed-by": "veltab", "fp.profile": "gone1"}),
		managed, now.Add(30*time.Minute))
	if !orphan || removable {
		t.Fatalf("grace-period orphan classified orphan=%v removable=%v, want true/false", orphan, removable)
	}

	// Past grace.
	orphan, removable = tr.classify("fp-gone1",
		info(now, map[string]string{"fp.managed-by": "veltab", "fp.profile": "gone1"}),
		managed, now.Add(orphanGrace+time.Minute))
	if !orphan || !removable {
		t.Fatalf("aged orphan classified orphan=%v removable=%v, want true/true", orphan, removable)
	}

	// A profile that comes back un-tracks its container.
	managed["gone1"] = struct{}{}
	orphan, _ = tr.classify("fp-gone1",
		info(now, map[string]string{"fp.managed-by": "veltab", "fp.profile": "gone1"}),
		managed, now.Add(2*orphanGrace))
	if orphan {
		t.Fatal("returned profile's container still classified orphan")
	}
	if _, tracked := tr.firstSeen["fp-gone1"]; tracked {
		t.Fatal("returned profile's container still tracked")
	}
}

func TestClassifyOwnershipRule(t *testing.T) {
	now := time.Now()
	old := now.Add(-2 * orphanGrace)
	managed := map[string]struct{}{"abc123": {}}
	tr := newOrphanTracker()

	cases := []struct {
		name        string
		info        *dockerapi.ContainerInfo
		wantOrphan  bool
		wantRemovab bool
	}{
		// The fp-probe2 shape: our naming, no labels at all.
		{"fp-probe2", info(old, nil), true, true},
		// Name-derived ownership for a deleted profile.
		{"fp-dead99", info(old, nil), true, true},
		// Label-owned, profile label missing, foreign name:
		// ours, owned by no profile.
		{"probe-x", info(old, map[string]string{"fp.managed-by": "veltab"}), true, true},
		// Someone else's containers: never ours.
		{"postgres", info(old, nil), false, false},
		{"fp", info(old, nil), false, false},
		{"my-fp-tool", info(old, map[string]string{"app": "other"}), false, false},
		// Managed via name alone.
		{"fp-abc123", info(old, nil), false, false},
	}
	for _, tc := range cases {
		orphan, removable := tr.classify(tc.name, tc.info, managed, now)
		if orphan != tc.wantOrphan || removable != tc.wantRemovab {
			t.Errorf("%s: got orphan=%v removable=%v, want %v/%v",
				tc.name, orphan, removable, tc.wantOrphan, tc.wantRemovab)
		}
	}
}

// fakeAdmin is a containerAdmin test double.
type fakeAdmin struct {
	containers map[string]*dockerapi.ContainerInfo
	removed    []string
	removeFn   func(ctx context.Context, name string) error
}

func (f *fakeAdmin) ListContainers(context.Context, map[string]string) (map[string]*dockerapi.ContainerInfo, error) {
	return f.containers, nil
}

func (f *fakeAdmin) Remove(ctx context.Context, name string) error {
	if f.removeFn != nil {
		return f.removeFn(ctx, name)
	}
	f.removed = append(f.removed, name)
	delete(f.containers, name)
	return nil
}

func TestSweepRemovesOnlyAgedOrphans(t *testing.T) {
	now := time.Now()
	old := now.Add(-2 * orphanGrace)
	fake := &fakeAdmin{containers: map[string]*dockerapi.ContainerInfo{
		"fp-abc123": info(old, map[string]string{"fp.managed-by": "veltab", "fp.profile": "abc123"}),
		"fp-probe2": info(old, nil),
		"fp-fresh":  info(now, nil),
		"postgres":  info(old, nil),
	}}
	managed := map[string]struct{}{"abc123": {}}
	sweepOrphans(context.Background(), fake, newOrphanTracker(), managed, nil, now)
	if len(fake.removed) != 1 || fake.removed[0] != "fp-probe2" {
		t.Fatalf("removed = %v, want [fp-probe2]", fake.removed)
	}
}

func TestSweepRemoveTimeoutDoesNotBlock(t *testing.T) {
	oldRemoveTimeout := orphanRemoveTimeout
	orphanRemoveTimeout = 50 * time.Millisecond
	defer func() { orphanRemoveTimeout = oldRemoveTimeout }()

	now := time.Now()
	old := now.Add(-2 * orphanGrace)
	fake := &fakeAdmin{
		containers: map[string]*dockerapi.ContainerInfo{"fp-stuck": info(old, nil)},
		removeFn: func(ctx context.Context, name string) error {
			<-ctx.Done() // a wedged daemon: only the timeout frees us
			return ctx.Err()
		},
	}
	start := time.Now()
	sweepOrphans(context.Background(), fake, newOrphanTracker(),
		map[string]struct{}{}, nil, now)
	if elapsed := time.Since(start); elapsed > 5*time.Second {
		t.Fatalf("sweep blocked for %v on a hung remove", elapsed)
	}
	// The failed removal stays tracked for the next sweep.
	if _, ok := fake.containers["fp-stuck"]; !ok {
		t.Fatal("stuck container vanished from listing unexpectedly")
	}
}
