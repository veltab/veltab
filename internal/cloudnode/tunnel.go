package cloudnode

import (
	"bytes"
	"context"
	"errors"
	"io/fs"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

// tunnelTokenFile holds the Cloudflare Tunnel token inside the
// data directory (0600). cloudflared reads it via --token-file,
// so the token never appears in argv, the environment, or logs.
const tunnelTokenFile = "cloudflared-token"

func (c *Client) tunnelTokenPath() string {
	return filepath.Join(c.dataDir, tunnelTokenFile)
}

// writeTunnelToken persists the tunnel token 0600 (atomic rename)
// for --token-file and for reuse across agent restarts.
func (c *Client) writeTunnelToken(token string) error {
	if err := os.MkdirAll(c.dataDir, 0o755); err != nil {
		return err
	}
	tmp := c.tunnelTokenPath() + ".tmp"
	if err := os.WriteFile(tmp, []byte(token+"\n"), 0o600); err != nil {
		return err
	}
	// WriteFile only applies the mode on creation; a leftover tmp
	// file could carry looser permissions.
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, c.tunnelTokenPath())
}

func (c *Client) readTunnelTokenFile() string {
	raw, err := os.ReadFile(c.tunnelTokenPath())
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(raw))
}

// tunnelCredentials resolves the tunnel token/hostname to run:
// explicit config wins, then the persisted registration state,
// then a previously written token file.
func (c *Client) tunnelCredentials() (token, hostname string) {
	hostname = c.cfg.TunnelHostname
	if state, ok := c.loadState(); ok {
		token = state.TunnelToken
		if state.TunnelHostname != "" {
			hostname = state.TunnelHostname
		}
	}
	if c.cfg.TunnelToken != "" {
		token = c.cfg.TunnelToken
	}
	if token == "" {
		token = c.readTunnelTokenFile()
	}
	return token, hostname
}

// startTunnel launches the cloudflared supervisor when a tunnel
// token is available. With only a manually configured hostname
// (legacy mode) the operator's own tunnel is left alone.
func (c *Client) startTunnel(ctx context.Context) {
	token, hostname := c.tunnelCredentials()
	if token == "" {
		if hostname != "" {
			log.Printf("cloudnode: using manually configured tunnel "+
				"hostname %s; not starting cloudflared", hostname)
		}
		return
	}
	go c.superviseTunnel(ctx, token, hostname)
}

// superviseTunnel runs cloudflared until ctx ends, restarting it
// with exponential backoff whenever it exits. The token is passed
// by file, child output is redacted before logging, and agent
// secrets are stripped from the child environment.
func (c *Client) superviseTunnel(ctx context.Context, token, hostname string) {
	if err := c.writeTunnelToken(token); err != nil {
		log.Printf("cloudnode: persist tunnel token: %v", err)
		return
	}
	binary := c.cfg.CloudflaredPath
	if binary == "" {
		binary = "cloudflared"
	}
	minBackoff := c.tunnelMinBackoff
	if minBackoff <= 0 {
		minBackoff = time.Second
	}
	maxBackoff := c.tunnelMaxBackoff
	if maxBackoff < minBackoff {
		maxBackoff = 30 * time.Second
	}
	if hostname != "" {
		log.Printf("cloudnode: starting cloudflared tunnel for %s", hostname)
	} else {
		log.Printf("cloudnode: starting cloudflared tunnel")
	}
	backoff := minBackoff
	for {
		started := time.Now()
		err := c.runCloudflared(ctx, binary, token)
		if ctx.Err() != nil {
			return
		}
		if time.Since(started) > time.Minute {
			backoff = minBackoff
		}
		if errors.Is(err, exec.ErrNotFound) || errors.Is(err, fs.ErrNotExist) {
			log.Printf("cloudnode: cloudflared binary %q not found: "+
				"use the official agent image (it bundles cloudflared), "+
				"install cloudflared, or set CLOUDFLARED_PATH "+
				"(retry in %s)", binary, backoff)
		} else if err != nil {
			log.Printf("cloudnode: cloudflared exited: %v (restart in %s)",
				err, backoff)
		} else {
			log.Printf("cloudnode: cloudflared exited (restart in %s)", backoff)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < maxBackoff {
			backoff *= 2
			if backoff > maxBackoff {
				backoff = maxBackoff
			}
		}
	}
}

func (c *Client) runCloudflared(ctx context.Context, binary, token string) error {
	cmd := exec.CommandContext(ctx, binary,
		"tunnel", "--no-autoupdate", "run",
		"--token-file", c.tunnelTokenPath())
	cmd.Env = tunnelChildEnv()
	out := &redactingLogWriter{secret: token}
	cmd.Stdout = out
	cmd.Stderr = out
	// Graceful stop: SIGTERM first, SIGKILL after the wait delay.
	cmd.Cancel = func() error {
		return cmd.Process.Signal(syscall.SIGTERM)
	}
	cmd.WaitDelay = 10 * time.Second
	err := cmd.Run()
	out.Flush()
	return err
}

// tunnelChildEnv is the agent environment minus its secrets:
// cloudflared needs none of them.
func tunnelChildEnv() []string {
	secret := map[string]bool{
		"ADMIN_PASSWORD":           true,
		"API_KEY":                  true,
		"BACKUP_PASSWORD":          true,
		"CLOUD_NODE_KEY":           true,
		"CLOUD_REGISTRATION_TOKEN": true,
		"CLOUD_TUNNEL_TOKEN":       true,
		"TUNNEL_TOKEN":             true,
	}
	env := os.Environ()
	filtered := env[:0]
	for _, kv := range env {
		name, _, _ := strings.Cut(kv, "=")
		if !secret[name] {
			filtered = append(filtered, kv)
		}
	}
	return filtered
}

// redactingLogWriter forwards child output to the agent log line
// by line, scrubbing the tunnel token if it ever appears.
type redactingLogWriter struct {
	mu     sync.Mutex
	secret string
	buf    []byte
}

func (w *redactingLogWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.buf = append(w.buf, p...)
	for {
		i := bytes.IndexByte(w.buf, '\n')
		if i < 0 {
			break
		}
		w.emit(w.buf[:i])
		w.buf = w.buf[i+1:]
	}
	if len(w.buf) > 64<<10 {
		w.emit(w.buf)
		w.buf = nil
	}
	return len(p), nil
}

// Flush emits any trailing partial line.
func (w *redactingLogWriter) Flush() {
	w.mu.Lock()
	defer w.mu.Unlock()
	if len(w.buf) > 0 {
		w.emit(w.buf)
		w.buf = nil
	}
}

func (w *redactingLogWriter) emit(line []byte) {
	text := strings.TrimRight(string(line), "\r")
	if w.secret != "" {
		text = strings.ReplaceAll(text, w.secret, "***")
	}
	if strings.TrimSpace(text) != "" {
		log.Printf("cloudflared: %s", text)
	}
}
