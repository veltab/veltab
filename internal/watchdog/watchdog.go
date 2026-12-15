// Package watchdog runs periodic maintenance: idle auto-stop,
// health restart, scheduled backups, and orphan container reaping.
package watchdog

import (
	"bytes"
	"context"
	"encoding/base64"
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
	"github.com/veltab/veltab/internal/auth"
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
	orphans := newOrphanTracker()
	var backupRunning atomic.Bool
	ticks := 0
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			ticks++
			if (ticks-1)%orphanSweepEvery == 0 {
				managed := make(map[string]struct{})
				for _, p := range st.Profiles() {
					managed[p.ID] = struct{}{}
				}
				sweepOrphans(ctx, docker, orphans, managed, auditLog, time.Now())
			}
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
	if len(currentProfiles) == 0 {
		return
	}
	containers, listErr := docker.ListContainers(ctx, map[string]string{"fp.managed-by": "veltab"})

	type runningTarget struct {
		p  *store.Profile
		ip string
	}
	var running []runningTarget
	for _, p := range currentProfiles {
		var ip string
		var isRunning bool
		if listErr == nil {
			c, ok := containers["fp-"+p.ID]
			isRunning = ok && c.State.Running
			if isRunning {
				ip = c.IP(cfg.DockerNetwork)
			}
		} else {
			info, err := docker.Inspect(ctx, "fp-"+p.ID)
			isRunning = err == nil && info != nil && info.State.Running
			if isRunning {
				ip = info.IP(cfg.DockerNetwork)
			}
		}
		if !isRunning {
			delete(failures, p.ID)
			continue
		}
		running = append(running, runningTarget{p: p, ip: ip})
	}

	healthyMap := make([]bool, len(running))
	sem := make(chan struct{}, 6)
	doneCh := make(chan int, len(running))
	for i, tgt := range running {
		go func(idx int, t runningTarget) {
			sem <- struct{}{}
			defer func() {
				<-sem
				doneCh <- idx
			}()
			healthyMap[idx] = t.ip != "" &&
				probe(ctx, t.ip, 9222, "/json/version", "") &&
				// KasmVNC serves /vnc.html on 6901 behind Basic
				// Auth (the profile's control user).
				probe(ctx, t.ip, 6901, "/vnc.html", kasmAuth(t.p))
		}(i, tgt)
	}
	for range running {
		<-doneCh
	}

	for i, tgt := range running {
		p := tgt.p
		if healthyMap[i] {
			delete(failures, p.ID)
		} else {
			failures[p.ID]++
			var startedAt time.Time
			if info, err := docker.Inspect(ctx, "fp-"+p.ID); err == nil && info != nil {
				startedAt, _ = time.Parse(time.RFC3339Nano, info.State.StartedAt)
			}
			if failures[p.ID] >= 2 && time.Since(startedAt) > 90*time.Second &&
				time.Since(lastRestart[p.ID]) > 10*time.Minute {
				log.Printf("profile %s unhealthy, restarting", p.Name)
				notify(ctx, cfg, "profile_unhealthy_restart", p.Name)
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

// kasmAuth is the Authorization header for the profile's
// read+write Kasm user (empty when the profile has no password).
func kasmAuth(p *store.Profile) string {
	if p == nil || p.VNCPassword == "" {
		return ""
	}
	return "Basic " + base64.StdEncoding.EncodeToString(
		[]byte(auth.KasmControlUser+":"+p.VNCPassword))
}

func probe(ctx context.Context, ip string, port int, path, authorization string) bool {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, fmt.Sprintf("http://%s:%d%s", ip, port, path), nil)
	if err != nil {
		return false
	}
	if authorization != "" {
		req.Header.Set("Authorization", authorization)
	}
	resp, err := probeClient.Do(req)
	if err != nil {
		return false
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func notify(ctx context.Context, cfg config.Config, event, profileName string) {
	if cfg.NotifyWebhook == "" {
		return
	}
	body, _ := json.Marshal(map[string]any{
		"source": "veltab", "event": event, "profile": profileName,
		"at": time.Now().UTC().Format(time.RFC3339),
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.NotifyWebhook, bytes.NewReader(body))
	if err != nil {
		return
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := notifyClient.Do(req)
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
		notify(ctx, cfg, "backup_failed", "")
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
