package cloudnode

import (
	"context"
	"encoding/json"
	"log"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const testTunnelToken = "eyJ0dW5uZWwtdG9rZW4tc2VjcmV0"
const testTunnelHostname = "node-1.nodes.veltab.app"

type lockedBuffer struct {
	mu  sync.Mutex
	buf strings.Builder
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func captureLogs(t *testing.T) *lockedBuffer {
	t.Helper()
	buf := &lockedBuffer{}
	log.SetOutput(buf)
	log.SetFlags(0)
	t.Cleanup(func() {
		log.SetOutput(os.Stderr)
		log.SetFlags(log.LstdFlags)
	})
	return buf
}

func fakeCloudflared(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "cloudflared")
	script := "#!/bin/sh\n" + body + "\n"
	if err := os.WriteFile(path, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return path
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func tunnelMock(t *testing.T) (*mockControlPlane, *httptest.Server) {
	t.Helper()
	mock := &mockControlPlane{
		tunnelToken:    testTunnelToken,
		tunnelHostname: testTunnelHostname,
	}
	server := httptest.NewServer(mock.handler())
	t.Cleanup(server.Close)
	return mock, server
}

// Zero-config: only the registration token is configured. Cloud
// assigns the tunnel hostname/token; both persist 0600 and the
// token never reaches the log.
func TestZeroConfigRegisterPersistsTunnel(t *testing.T) {
	logs := captureLogs(t)
	mock, server := tunnelMock(t)
	dir := t.TempDir()

	cfg := Config{APIURL: server.URL, RegistrationToken: "vtr_test", Capacity: 8}
	client := New(cfg, dir, "test")
	if err := client.Validate(); err != nil {
		t.Fatal(err)
	}
	key, err := client.EnsureRegistered(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if key != "vtn_testkey" {
		t.Fatalf("key = %q", key)
	}
	body := mock.lastRegister.Load().(map[string]any)
	if _, ok := body["tunnelHostname"]; ok {
		t.Fatalf("zero-config registration sent tunnelHostname: %v", body)
	}
	if body["displayName"] == "" || body["displayName"] == nil {
		t.Fatalf("displayName not defaulted: %v", body)
	}

	stateRaw, err := os.ReadFile(filepath.Join(dir, stateFile))
	if err != nil {
		t.Fatal(err)
	}
	var state State
	if err := json.Unmarshal(stateRaw, &state); err != nil {
		t.Fatal(err)
	}
	if state.TunnelHostname != testTunnelHostname ||
		state.TunnelToken != testTunnelToken {
		t.Fatalf("state = %+v", state)
	}
	for _, name := range []string{stateFile, tunnelTokenFile} {
		info, err := os.Stat(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("%s mode = %v, want 0600", name, info.Mode().Perm())
		}
	}
	tokenRaw, err := os.ReadFile(filepath.Join(dir, tunnelTokenFile))
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(tokenRaw)) != testTunnelToken {
		t.Fatal("token file does not hold the tunnel token")
	}
	if strings.Contains(logs.String(), testTunnelToken) ||
		strings.Contains(logs.String(), "vtn_testkey") {
		t.Fatalf("secret leaked to log:\n%s", logs)
	}
	if !strings.Contains(logs.String(), testTunnelHostname) {
		t.Fatalf("assigned hostname not logged:\n%s", logs)
	}
}

// Restart: registration token env is gone; the persisted tunnel
// token starts cloudflared via --token-file (never argv), agent
// secrets are stripped from the child environment, and the
// one-time registration token is not exchanged again.
func TestTunnelRestartReusesPersistedToken(t *testing.T) {
	logs := captureLogs(t)
	t.Setenv("CLOUD_REGISTRATION_TOKEN", "vtr_env_secret")
	// Non-secret sentinel: its presence in the child's env dump
	// proves the dump ran to completion and that non-secret
	// variables pass through tunnelChildEnv unchanged.
	t.Setenv("VELTAB_TEST_ENV_SENTINEL", "cloudnode-env-ok")
	mock, server := tunnelMock(t)
	dir := t.TempDir()

	cfg := Config{APIURL: server.URL, RegistrationToken: "vtr_test", Capacity: 8}
	if _, err := New(cfg, dir, "test").EnsureRegistered(context.Background()); err != nil {
		t.Fatal(err)
	}

	marker := filepath.Join(t.TempDir(), "invocation")
	// Script order is the synchronisation contract: the env dump
	// runs FIRST and the token line is appended to the marker
	// LAST, so observing the token in the marker (the waitFor
	// condition below) happens-after the env file is fully
	// written and closed — the shell executes sequentially.
	// Previously env ran after the token line, so waitFor could
	// return before env executed, and the cancel below then
	// SIGTERMed the shell (runCloudflared's Cancel) before it
	// ever ran env, leaving invocation.env missing (~22%
	// failure under parallel load, tunnel_test.go read of
	// marker+".env": no such file or directory).
	fake := fakeCloudflared(t, `
env >> `+marker+`.env
echo "$@" >> `+marker+`
for a in "$@"; do last="$a"; done
cat "$last" >> `+marker+`
sleep 5`)
	restart := Config{APIURL: server.URL, Capacity: 8, CloudflaredPath: fake}
	client := New(restart, dir, "test")
	client.Interval = 10 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		client.RunWithRegistration(ctx, nil)
		close(done)
	}()
	// Wait for every artifact asserted below, not just the
	// marker: the token in the marker AND the completed env
	// dump (sentinel line present). Bounded polling (waitFor:
	// 5s deadline, 10ms interval) on these explicit conditions
	// is what makes the subsequent cancel + reads deterministic:
	// by the time cancel SIGTERMs the child, both files are
	// already fully written.
	waitFor(t, "cloudflared invocation", func() bool {
		raw, err := os.ReadFile(marker)
		if err != nil || !strings.Contains(string(raw), testTunnelToken) {
			return false
		}
		envRaw, err := os.ReadFile(marker + ".env")
		return err == nil &&
			strings.Contains(string(envRaw), "VELTAB_TEST_ENV_SENTINEL=cloudnode-env-ok")
	})
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("RunWithRegistration did not stop")
	}

	raw, err := os.ReadFile(marker)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) < 2 {
		t.Fatalf("marker = %q", raw)
	}
	if !strings.Contains(lines[0], "--token-file") {
		t.Fatalf("cloudflared args = %q, want --token-file", lines[0])
	}
	if strings.Contains(lines[0], testTunnelToken) {
		t.Fatalf("tunnel token in argv: %q", lines[0])
	}
	if strings.TrimSpace(lines[1]) != testTunnelToken {
		t.Fatal("token file passed to cloudflared holds wrong token")
	}
	envRaw, err := os.ReadFile(marker + ".env")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(envRaw), "vtr_env_secret") {
		t.Fatal("agent secret leaked into cloudflared environment")
	}
	if !strings.Contains(string(envRaw), "VELTAB_TEST_ENV_SENTINEL=cloudnode-env-ok") {
		t.Fatal("non-secret env var missing from cloudflared environment")
	}
	if mock.registers.Load() != 1 {
		t.Fatalf("registers = %d, want 1", mock.registers.Load())
	}
	if strings.Contains(logs.String(), testTunnelToken) {
		t.Fatalf("tunnel token leaked to log:\n%s", logs)
	}
}

// Supervisor: cloudflared exiting is restarted with backoff, and
// a token echoed by the child is redacted from the agent log.
func TestTunnelSupervisorRestartsAndRedacts(t *testing.T) {
	logs := captureLogs(t)
	_, server := tunnelMock(t)
	dir := t.TempDir()

	cfg := Config{APIURL: server.URL, RegistrationToken: "vtr_test", Capacity: 8}
	if _, err := New(cfg, dir, "test").EnsureRegistered(context.Background()); err != nil {
		t.Fatal(err)
	}

	countFile := filepath.Join(t.TempDir(), "count")
	fake := fakeCloudflared(t, `
n=0
[ -f `+countFile+` ] && n=$(cat `+countFile+`)
n=$((n+1))
echo "$n" > `+countFile+`
for a in "$@"; do last="$a"; done
echo "starting with $(cat "$last")"
if [ "$n" -lt 2 ]; then exit 1; fi
sleep 5`)
	client := New(Config{
		APIURL: server.URL, Capacity: 8, CloudflaredPath: fake,
	}, dir, "test")
	client.Interval = 10 * time.Millisecond
	client.tunnelMinBackoff = 10 * time.Millisecond
	client.tunnelMaxBackoff = 20 * time.Millisecond
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		client.RunWithRegistration(ctx, nil)
		close(done)
	}()
	waitFor(t, "cloudflared restart", func() bool {
		raw, err := os.ReadFile(countFile)
		return err == nil && strings.TrimSpace(string(raw)) == "2"
	})
	// Give the redacting writer a moment to flush the echo.
	waitFor(t, "redacted child output", func() bool {
		return strings.Contains(logs.String(), "***")
	})
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("RunWithRegistration did not stop")
	}
	if strings.Contains(logs.String(), testTunnelToken) {
		t.Fatalf("tunnel token leaked to log:\n%s", logs)
	}
}

// Legacy manual mode: hostname configured, no tunnel token in
// the response — the agent registers the hostname and does not
// start cloudflared.
func TestManualTunnelHostnameCompat(t *testing.T) {
	logs := captureLogs(t)
	mock := &mockControlPlane{}
	server := httptest.NewServer(mock.handler())
	defer server.Close()
	dir := t.TempDir()

	marker := filepath.Join(t.TempDir(), "invocation")
	fake := fakeCloudflared(t, "echo ran >> "+marker)
	cfg := testConfig(server.URL)
	cfg.CloudflaredPath = fake
	client := New(cfg, dir, "test")
	client.Interval = 10 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	client.RunWithRegistration(ctx, nil)

	body := mock.lastRegister.Load().(map[string]any)
	if body["tunnelHostname"] != "node-a.example.com" ||
		body["displayName"] != "Mac mini" {
		t.Fatalf("manual registration body = %v", body)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("cloudflared started in manual tunnel mode")
	}
	if !strings.Contains(logs.String(), "manually configured tunnel") {
		t.Fatalf("manual mode not logged:\n%s", logs)
	}
}

func TestRegisterResponseTunnelAliases(t *testing.T) {
	cases := []struct {
		name string
		json string
	}{
		{"canonical", `{"tunnelToken":"tok","tunnelHostname":"h.example.com"}`},
		{"snake", `{"tunnel_token":"tok","tunnel_hostname":"h.example.com"}`},
		{"nested", `{"tunnel":{"token":"tok","hostname":"h.example.com"}}`},
		{"cloudflare", `{"cloudflareTunnelToken":"tok","hostname":"h.example.com"}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var resp registerResponse
			if err := json.Unmarshal([]byte(tc.json), &resp); err != nil {
				t.Fatal(err)
			}
			token, hostname := resp.tunnel()
			if token != "tok" || hostname != "h.example.com" {
				t.Fatalf("tunnel() = %q, %q", token, hostname)
			}
		})
	}
}
