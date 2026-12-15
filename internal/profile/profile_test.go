package profile

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/config"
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
