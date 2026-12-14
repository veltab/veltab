// Package watchdog runs periodic maintenance: idle auto-stop,
// health restart, and scheduled backups.
package watchdog

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/config"
	"github.com/veltab/veltab/internal/dockerapi"
	"github.com/veltab/veltab/internal/lease"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

// Run ticks every minute until ctx is done.
func Run(ctx context.Context, cfg config.Config, st *store.Store,
	profiles *profile.Service, docker *dockerapi.Client,
	leases *lease.Manager, auditLog *audit.Log) {
	failures := map[string]int{}
	lastRestart := map[string]time.Time{}
	var backupRunning atomic.Bool
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			tick(ctx, cfg, st, profiles, docker, leases, auditLog,
				failures, lastRestart)
			if backupRunning.CompareAndSwap(false, true) {
				go func() {
					defer backupRunning.Store(false)
					scheduledBackup(ctx, cfg, profiles, auditLog)
				}()
			}
		}
	}
}

func tick(ctx context.Context, cfg config.Config, st *store.Store,
	profiles *profile.Service, docker *dockerapi.Client,
	leases *lease.Manager, auditLog *audit.Log,
	failures map[string]int, lastRestart map[string]time.Time) {
	currentProfiles := st.Profiles()
	activeIDs := make(map[string]struct{}, len(currentProfiles))
	for _, p := range currentProfiles {
		activeIDs[p.ID] = struct{}{}
	}
	for id := range failures {
		if _, ok := activeIDs[id]; !ok {
			delete(failures, id)
		}
	}
	for id := range lastRestart {
		if _, ok := activeIDs[id]; !ok {
			delete(lastRestart, id)
		}
	}
	for _, p := range currentProfiles {
		info, err := docker.Inspect(ctx, "fp-"+p.ID)
		if err != nil || info == nil || !info.State.Running {
			delete(failures, p.ID)
			continue
		}
		ip := info.IP(cfg.DockerNetwork)
		healthy := ip != "" && probe(ip, 9222, "/json/version") &&
			probe(ip, 6080, "/vnc.html")
		if healthy {
			delete(failures, p.ID)
		} else {
			failures[p.ID]++
			startedAt, _ := time.Parse(time.RFC3339Nano, info.State.StartedAt)
			if failures[p.ID] >= 2 && time.Since(startedAt) > 90*time.Second &&
				time.Since(lastRestart[p.ID]) > 10*time.Minute {
				log.Printf("profile %s unhealthy, restarting", p.Name)
				notify(cfg, "profile_unhealthy_restart", p.Name)
				lastRestart[p.ID] = time.Now()
				delete(failures, p.ID)
				leases.Touch(p.ID)
				_ = docker.Restart(ctx, "fp-"+p.ID)
				continue
			}
		}
		state := leases.State(p.ID)
		if cfg.IdleStopMinutes > 0 &&
			state.Viewers == 0 &&
			state.CDPConnections == 0 &&
			state.LeaseHolder == "" &&
			time.Since(leases.LastActivity(p.ID)) >
				time.Duration(cfg.IdleStopMinutes)*time.Minute {
			log.Printf("profile %s idle, auto-stopping", p.Name)
			auditLog.Record("system", "idle_stop", map[string]any{"profile": p.Name})
			_ = profiles.Stop(ctx, p)
		}
	}
}

var (
	probeClient  = &http.Client{Timeout: 3 * time.Second}
	notifyClient = &http.Client{Timeout: 8 * time.Second}
)

func probe(ip string, port int, path string) bool {
	resp, err := probeClient.Get(fmt.Sprintf("http://%s:%d%s", ip, port, path))
	if err != nil {
		return false
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func notify(cfg config.Config, event, profileName string) {
	if cfg.NotifyWebhook == "" {
		return
	}
	body, _ := json.Marshal(map[string]any{
		"source": "veltab", "event": event, "profile": profileName,
		"at": time.Now().UTC().Format(time.RFC3339),
	})
	resp, err := notifyClient.Post(cfg.NotifyWebhook, "application/json",
		bytes.NewReader(body))
	if err == nil {
		_, _ = io.Copy(io.Discard, resp.Body)
		_ = resp.Body.Close()
	}
}

func scheduledBackup(ctx context.Context, cfg config.Config,
	profiles *profile.Service, auditLog *audit.Log) {
	if cfg.BackupHours <= 0 {
		return
	}
	dir := filepath.Join(cfg.DataDir, "backups")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return
	}
	entries, _ := os.ReadDir(dir)
	var backups []string
	var last time.Time
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), "veltab-backup-") {
			backups = append(backups, entry.Name())
			if info, err := entry.Info(); err == nil && info.ModTime().After(last) {
				last = info.ModTime()
			}
		}
	}
	if time.Since(last) < time.Duration(cfg.BackupHours)*time.Hour {
		return
	}
	filename := "veltab-backup-" +
		time.Now().UTC().Format("2006-01-02T15-04-05Z") + ".tar.gz"
	if cfg.BackupPassword != "" {
		filename += ".enc"
	}
	target := filepath.Join(dir, filename)
	tmp := target + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		log.Printf("scheduled backup open failed: %v", err)
		return
	}
	if err := profiles.BackupTo(ctx, f, cfg.BackupPassword); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		log.Printf("scheduled backup failed: %v", err)
		notify(cfg, "backup_failed", "")
		return
	}
	info, statErr := f.Stat()
	_ = f.Close()
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		log.Printf("scheduled backup rename failed: %v", err)
		return
	}
	var size int64
	if statErr == nil {
		size = info.Size()
	}
	backups = append(backups, filename)
	sort.Strings(backups)
	for len(backups) > cfg.BackupKeep && len(backups) > 0 {
		_ = os.Remove(filepath.Join(dir, backups[0]))
		backups = backups[1:]
	}
	auditLog.Record("system", "scheduled_backup",
		map[string]any{"filename": filename, "bytes": size})
	log.Printf("scheduled backup written: %s", filename)
}
