package watchdog

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/config"
	"github.com/veltab/veltab/internal/dockerapi"
	"github.com/veltab/veltab/internal/lease"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

func TestProbe(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/ok" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("ok"))
			return
		}
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(u.Port())
	if err != nil {
		t.Fatal(err)
	}

	if !probe(context.Background(), u.Hostname(), port, "/ok", "") {
		t.Fatalf("expected probe /ok to succeed")
	}
	if probe(context.Background(), u.Hostname(), port, "/fail", "") {
		t.Fatalf("expected probe /fail to return false")
	}
}

func TestTickPrunesStaleMaps(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	auditLog := audit.Open(dir)
	leases := lease.NewManager()
	cfg := config.Config{DataDir: dir}
	docker := &dockerapi.Client{}
	svc := &profile.Service{
		Cfg:    cfg,
		Store:  st,
		Docker: docker,
		Lease:  leases,
		Audit:  auditLog,
	}

	failures := map[string]int{"deleted-1": 3}
	lastRestart := map[string]time.Time{"deleted-1": time.Now().Add(-5 * time.Minute)}

	tick(context.Background(), cfg, st, svc, docker, leases, auditLog, failures, lastRestart)

	if len(failures) != 0 {
		t.Fatalf("expected failures map pruned, got %+v", failures)
	}
	if len(lastRestart) != 0 {
		t.Fatalf("expected lastRestart map pruned, got %+v", lastRestart)
	}
}

func TestScheduledBackupStreamsAndPrunes(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	auditLog := audit.Open(dir)
	cfg := config.Config{
		DataDir:     dir,
		BackupHours: 1,
		BackupKeep:  2,
	}
	svc := &profile.Service{
		Cfg:   cfg,
		Store: st,
		Audit: auditLog,
	}

	backupDir := filepath.Join(dir, "backups")
	if err := os.MkdirAll(backupDir, 0o755); err != nil {
		t.Fatal(err)
	}
	// Create two old backups (> 1 hour ago) so scheduledBackup runs and prunes the oldest.
	old1 := filepath.Join(backupDir, "veltab-backup-2020-01-01T00-00-00Z.tar.gz")
	old2 := filepath.Join(backupDir, "veltab-backup-2020-01-02T00-00-00Z.tar.gz")
	oldTime := time.Now().Add(-3 * time.Hour)
	for _, p := range []string{old1, old2} {
		if err := os.WriteFile(p, []byte("old"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, oldTime, oldTime); err != nil {
			t.Fatal(err)
		}
	}

	scheduledBackup(context.Background(), cfg, svc, auditLog)

	entries, err := os.ReadDir(backupDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 2 {
		t.Fatalf("expected 2 backups kept, got %d", len(entries))
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("unexpected leftover .tmp file: %s", e.Name())
		}
		if e.Name() == filepath.Base(old1) {
			t.Fatalf("expected oldest backup %s to be pruned", old1)
		}
	}

	// Running again immediately should skip because the new backup is < 1h old.
	scheduledBackup(context.Background(), cfg, svc, auditLog)
	recent := auditLog.Recent(5)
	if len(recent) != 1 || recent[0]["action"] != "scheduled_backup" {
		t.Fatalf("expected exactly 1 scheduled_backup audit entry, got %+v", recent)
	}
}
