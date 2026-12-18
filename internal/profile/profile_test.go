package profile

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/config"
	"github.com/veltab/veltab/internal/dockerapi"
	"github.com/veltab/veltab/internal/lease"
	"github.com/veltab/veltab/internal/store"
)

func TestPublicMasksSecrets(t *testing.T) {
	p := &store.Profile{
		Name:        "shop",
		Proxy:       "socks5://user:secret@proxy.example.com:1080",
		VNCPassword: "vnc-secret",
	}
	public := Public(p)
	if public.VNCPassword != "" {
		t.Fatal("VNC password leaked")
	}
	if public.Proxy != "socks5://***@proxy.example.com:1080" {
		t.Fatalf("proxy = %q", public.Proxy)
	}
	if p.Proxy != "socks5://user:secret@proxy.example.com:1080" {
		t.Fatal("original profile mutated")
	}
}

func TestPublicDirectProxyUnchanged(t *testing.T) {
	public := Public(&store.Profile{Proxy: "socks5://proxy.example.com:1080"})
	if public.Proxy != "socks5://proxy.example.com:1080" {
		t.Fatalf("proxy = %q", public.Proxy)
	}
}

func TestSanitizeLabel(t *testing.T) {
	cases := map[string]string{
		"":             "manual",
		"before login": "before-login",
		"a/b\\c:d":     "a-b-c-d",
		"keep-This_1":  "keep-This_1",
	}
	for in, want := range cases {
		if got := sanitizeLabel(in); got != want {
			t.Errorf("sanitizeLabel(%q) = %q, want %q", in, got, want)
		}
	}
	long := sanitizeLabel("abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz")
	if len(long) != 40 {
		t.Errorf("long label len = %d, want 40", len(long))
	}
}

func TestPruneSnapshotsKeepsNewestTenAndAudits(t *testing.T) {
	dir := t.TempDir()
	svc := &Service{
		Cfg:   config.Config{DataDir: dir},
		Audit: audit.Open(dir),
	}
	p := &store.Profile{ID: "p1", Name: "shop"}
	snapDir := filepath.Join(dir, "snapshots", "p1")
	if err := os.MkdirAll(snapDir, 0o755); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 12; i++ {
		name := fmt.Sprintf("2026-01-%02dT00-00-00-000Z-manual.tar", i)
		if err := os.WriteFile(filepath.Join(snapDir, name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	svc.pruneSnapshots(p)
	remaining := svc.Snapshots("p1")
	if len(remaining) != 10 {
		t.Fatalf("remaining = %d, want 10", len(remaining))
	}
	if !strings.HasPrefix(remaining[0].Name, "2026-01-03") {
		t.Fatalf("oldest remaining = %q, want the 2026-01-03 snapshot", remaining[0].Name)
	}
	log, err := os.ReadFile(filepath.Join(dir, "audit.log"))
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(string(log), `"snapshot_prune"`); n != 2 {
		t.Fatalf("snapshot_prune audit entries = %d, want 2", n)
	}
}

func TestBackupEncryptRoundTrip(t *testing.T) {
	plain := []byte("fake tar contents with login state")
	encrypted, err := encryptBackup(plain, "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(encrypted, plain) {
		t.Fatal("plaintext visible in encrypted backup")
	}
	decrypted, err := DecryptBackup(encrypted, "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(decrypted, plain) {
		t.Fatal("round trip mismatch")
	}
	if _, err := DecryptBackup(encrypted, "wrong password"); err == nil {
		t.Fatal("wrong password accepted")
	}
}

func TestContainerEnvPlatform(t *testing.T) {
	svc := &Service{}
	envFor := func(p *store.Profile) string {
		t.Helper()
		for _, e := range svc.containerEnv(p) {
			if strings.HasPrefix(e, "FINGERPRINT_PLATFORM=") {
				return e
			}
		}
		return ""
	}
	// Profiles created before the Platform field existed (empty)
	// keep the historical windows behaviour.
	if got := envFor(&store.Profile{Seed: 7}); got != "FINGERPRINT_PLATFORM=windows" {
		t.Fatalf("empty platform env = %q, want FINGERPRINT_PLATFORM=windows", got)
	}
	if got := envFor(&store.Profile{Seed: 7, Platform: "macos"}); got != "FINGERPRINT_PLATFORM=macos" {
		t.Fatalf("macos platform env = %q, want FINGERPRINT_PLATFORM=macos", got)
	}
	if got := envFor(&store.Profile{Seed: 7, Platform: "linux"}); got != "FINGERPRINT_PLATFORM=linux" {
		t.Fatalf("linux platform env = %q, want FINGERPRINT_PLATFORM=linux", got)
	}
}

func TestCreateWithPlatform(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	svc := &Service{Store: st}
	created, err := svc.Create(context.Background(), CreateSpec{
		Name: "mac-shop", Timezone: "UTC", Language: "en-US", Platform: "macos",
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Platform != "macos" {
		t.Fatalf("created platform = %q, want macos", created.Platform)
	}
	if stored := st.ProfileByIDOrName("mac-shop"); stored == nil || stored.Platform != "macos" {
		t.Fatalf("stored platform = %+v, want macos", stored)
	}
	if _, err := svc.Create(context.Background(), CreateSpec{
		Name: "bad-platform", Timezone: "UTC", Language: "en-US", Platform: "solaris",
	}); err == nil {
		t.Fatal("invalid platform accepted on create")
	}
	if st.ProfileByIDOrName("bad-platform") != nil {
		t.Fatal("profile with invalid platform was stored")
	}
}

func TestContainerEnvEngine(t *testing.T) {
	svc := &Service{}
	envMap := func(p *store.Profile) map[string]string {
		t.Helper()
		out := map[string]string{}
		for _, e := range svc.containerEnv(p) {
			if k, v, ok := strings.Cut(e, "="); ok {
				out[k] = v
			}
		}
		return out
	}
	for _, tc := range []struct {
		name   string
		engine string
	}{
		{"empty", ""},
		{"adryfish", "adryfish"},
	} {
		env := envMap(&store.Profile{Seed: 7, Engine: tc.engine})
		if env["BROWSER_ENGINE"] != "adryfish" {
			t.Fatalf("%s BROWSER_ENGINE = %q, want adryfish", tc.name, env["BROWSER_ENGINE"])
		}
		if _, ok := env["GPU_VENDOR"]; ok {
			t.Fatalf("%s unexpected GPU_VENDOR: %v", tc.name, env)
		}
		if _, ok := env["GPU_RENDERER"]; ok {
			t.Fatalf("%s unexpected GPU_RENDERER: %v", tc.name, env)
		}
	}
	{
		env := envMap(&store.Profile{Seed: 7, Engine: "camoucat"})
		if env["BROWSER_ENGINE"] != "camoucat" {
			t.Fatalf("camoucat BROWSER_ENGINE = %q, want camoucat", env["BROWSER_ENGINE"])
		}
		if _, ok := env["GPU_VENDOR"]; ok {
			t.Fatalf("camoucat unexpected GPU_VENDOR: %v", env)
		}
		if _, ok := env["GPU_RENDERER"]; ok {
			t.Fatalf("camoucat unexpected GPU_RENDERER: %v", env)
		}
	}
	backends := []struct {
		platform string
		want     string
		notWant  string
	}{
		{"windows", "Direct3D11", "OpenGL"},
		{"linux", "OpenGL", "Direct3D11"},
		{"macos", "Metal", "Direct3D11"},
	}
	for _, tc := range backends {
		env := envMap(&store.Profile{Seed: 7, Engine: "clearcote", Platform: tc.platform})
		if env["BROWSER_ENGINE"] != "clearcote" {
			t.Fatalf("%s BROWSER_ENGINE = %q, want clearcote", tc.platform, env["BROWSER_ENGINE"])
		}
		if env["GPU_VENDOR"] == "" || env["GPU_RENDERER"] == "" {
			t.Fatalf("%s missing GPU env: %v", tc.platform, env)
		}
		if !strings.Contains(env["GPU_RENDERER"], tc.want) ||
			strings.Contains(env["GPU_RENDERER"], tc.notWant) {
			t.Fatalf("%s GPU_RENDERER = %q, want %s backend", tc.platform, env["GPU_RENDERER"], tc.want)
		}
	}
}

func TestCreateWithEngine(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	svc := &Service{Store: st}
	created, err := svc.Create(context.Background(), CreateSpec{
		Name: "clear-shop", Timezone: "UTC", Language: "en-US", Engine: "clearcote",
	})
	if err != nil {
		t.Fatal(err)
	}
	if created.Engine != "clearcote" {
		t.Fatalf("created engine = %q, want clearcote", created.Engine)
	}
	if stored := st.ProfileByIDOrName("clear-shop"); stored == nil || stored.Engine != "clearcote" {
		t.Fatalf("stored engine = %+v, want clearcote", stored)
	}
	if _, err := svc.Create(context.Background(), CreateSpec{
		Name: "bad-engine", Timezone: "UTC", Language: "en-US", Engine: "solaris",
	}); err == nil {
		t.Fatal("invalid engine accepted on create")
	}
	if st.ProfileByIDOrName("bad-engine") != nil {
		t.Fatal("profile with invalid engine was stored")
	}
}

func TestEffectiveEngine(t *testing.T) {
	if got := effectiveEngine(""); got != "adryfish" {
		t.Fatalf("effectiveEngine(\"\") = %q, want adryfish", got)
	}
	if got := effectiveEngine("adryfish"); got != "adryfish" {
		t.Fatalf("effectiveEngine(adryfish) = %q", got)
	}
	if got := effectiveEngine("clearcote"); got != "clearcote" {
		t.Fatalf("effectiveEngine(clearcote) = %q", got)
	}
	if got := effectiveEngine("camoucat"); got != "camoucat" {
		t.Fatalf("effectiveEngine(camoucat) = %q", got)
	}
	if got := EffectiveEngine(""); got != "adryfish" {
		t.Fatalf("EffectiveEngine(\"\") = %q, want adryfish", got)
	}
	if got := EffectiveEngine("camoucat"); got != "camoucat" {
		t.Fatalf("EffectiveEngine(camoucat) = %q", got)
	}
}

func TestBrowserImageSelectsByEngine(t *testing.T) {
	svc := &Service{Cfg: config.Config{
		BrowserImage:          "adryfish-image",
		BrowserImageClearcote: "clearcote-image",
		BrowserImageCamoucat:  "camoucat-image",
	}}
	if got := svc.browserImage(&store.Profile{}); got != "adryfish-image" {
		t.Fatalf("empty engine image = %q, want adryfish-image", got)
	}
	if got := svc.browserImage(&store.Profile{Engine: "clearcote"}); got != "clearcote-image" {
		t.Fatalf("clearcote image = %q, want clearcote-image", got)
	}
	if got := svc.browserImage(&store.Profile{Engine: "camoucat"}); got != "camoucat-image" {
		t.Fatalf("camoucat image = %q, want camoucat-image", got)
	}
}

func TestContainerEnvCameraPassthrough(t *testing.T) {
	svc := &Service{}
	off := svc.containerEnv(&store.Profile{Seed: 7})
	for _, e := range off {
		if strings.HasPrefix(e, "CAMERA_PASSTHROUGH=") {
			t.Fatalf("camera env present while disabled: %v", off)
		}
	}
	on := svc.containerEnv(&store.Profile{Seed: 7, CameraPassthrough: true})
	found := false
	for _, e := range on {
		if e == "CAMERA_PASSTHROUGH=1" {
			found = true
		}
	}
	if !found {
		t.Fatalf("CAMERA_PASSTHROUGH=1 missing: %v", on)
	}
}

// fakeDockerService returns a Service whose Docker client talks
// to a fake Docker daemon on a unix socket. inspectBody is served
// for every container inspect; listStatus is the HTTP status for
// the container-list endpoint (non-200 makes Statuses fall back
// to per-profile inspect).
func fakeDockerService(t *testing.T, inspectBody string, listStatus int) *Service {
	t.Helper()
	sock := filepath.Join(t.TempDir(), "docker.sock")
	listener, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	mux := http.NewServeMux()
	mux.HandleFunc("/v1.44/containers/json", func(w http.ResponseWriter, _ *http.Request) {
		if listStatus != http.StatusOK {
			w.WriteHeader(listStatus)
			return
		}
		_, _ = w.Write([]byte("[]"))
	})
	mux.HandleFunc("/v1.44/containers/", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(inspectBody))
	})
	go func() { _ = http.Serve(listener, mux) }()
	return &Service{
		Docker: dockerapi.New(sock),
		Lease:  lease.NewManager(),
	}
}

const testStartedAt = "2026-12-16T01:02:03.123456789Z"

func TestStatusStartedAtWhenRunning(t *testing.T) {
	svc := fakeDockerService(t,
		`{"State":{"Running":true,"StartedAt":"`+testStartedAt+`"},"NetworkSettings":{"Networks":{}}}`,
		http.StatusOK)
	st := svc.Status(context.Background(), &store.Profile{ID: "p1", Name: "shop"})
	if !st.Running {
		t.Fatal("expected running")
	}
	if st.StartedAt != testStartedAt {
		t.Fatalf("StartedAt = %q, want %q", st.StartedAt, testStartedAt)
	}
	data, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"startedAt":"`+testStartedAt+`"`) {
		t.Fatalf("marshaled status missing startedAt: %s", data)
	}
}

func TestStatusStartedAtEmptyWhenStopped(t *testing.T) {
	// Docker reports the last start time even for a stopped
	// container; the contract is empty unless currently running.
	svc := fakeDockerService(t,
		`{"State":{"Running":false,"StartedAt":"`+testStartedAt+`"},"NetworkSettings":{"Networks":{}}}`,
		http.StatusOK)
	st := svc.Status(context.Background(), &store.Profile{ID: "p1", Name: "shop"})
	if st.Running {
		t.Fatal("expected stopped")
	}
	if st.StartedAt != "" {
		t.Fatalf("StartedAt = %q, want empty when stopped", st.StartedAt)
	}
	data, err := json.Marshal(st)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), `"startedAt"`) {
		t.Fatalf("marshaled status must omit startedAt when stopped: %s", data)
	}
}

func TestStatusesStartedAtWhenRunning(t *testing.T) {
	// List endpoint fails, so Statuses falls back to per-profile
	// inspect — the path that carries State.StartedAt.
	svc := fakeDockerService(t,
		`{"State":{"Running":true,"StartedAt":"`+testStartedAt+`"},"NetworkSettings":{"Networks":{}}}`,
		http.StatusInternalServerError)
	out := svc.Statuses(context.Background(), []*store.Profile{{ID: "p1", Name: "shop"}})
	if len(out) != 1 {
		t.Fatalf("statuses = %d, want 1", len(out))
	}
	if !out[0].Running || out[0].StartedAt != testStartedAt {
		t.Fatalf("status = running %v startedAt %q, want running with %q",
			out[0].Running, out[0].StartedAt, testStartedAt)
	}
}
