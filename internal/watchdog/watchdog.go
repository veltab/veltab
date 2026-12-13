// Package watchdog runs periodic maintenance: idle auto-stop,
// health restart, and scheduled backups.
package watchdog

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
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
	for _, p := range st.Profiles() {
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

func probe(ip string, port int, path string) bool {
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(fmt.Sprintf("http://%s:%d%s", ip, port, path))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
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
	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Post(cfg.NotifyWebhook, "application/json",
		bytes.NewReader(body))
	if err == nil {
		resp.Body.Close()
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
	data, err := profiles.Backup(ctx, cfg.BackupPassword)
	if err != nil {
		log.Printf("scheduled backup failed: %v", err)
		notify(cfg, "backup_failed", "")
		return
	}
	filename := "veltab-backup-" +
		time.Now().UTC().Format("2006-01-02T15-04-05Z") + ".tar.gz"
	if cfg.BackupPassword != "" {
		filename += ".enc"
	}
	if err := os.WriteFile(filepath.Join(dir, filename), data, 0o600); err != nil {
		log.Printf("scheduled backup write failed: %v", err)
		return
	}
	backups = append(backups, filename)
	sort.Strings(backups)
	for len(backups) > cfg.BackupKeep && len(backups) > 0 {
		_ = os.Remove(filepath.Join(dir, backups[0]))
		backups = backups[1:]
	}
	auditLog.Record("system", "scheduled_backup",
		map[string]any{"filename": filename, "bytes": len(data)})
	log.Printf("scheduled backup written: %s", filename)
}
