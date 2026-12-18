package config

import (
	"os"
	"path/filepath"
	"testing"
)

func clearEnv(t *testing.T, dataDir string) {
	t.Helper()
	for _, key := range []string{
		"ADMIN_PASSWORD", "API_KEY", "BROWSER_IMAGE", "BROWSER_IMAGE_CLEARCOTE",
		"BROWSER_IMAGE_CAMOUCAT",
		"CLOUD_REGISTRATION_TOKEN", "CLOUD_NODE_KEY",
		"CLOUD_NODE_NAME", "CLOUD_TUNNEL_HOSTNAME",
		"CLOUD_TUNNEL_TOKEN", "CLOUDFLARED_PATH",
		"CLOUD_SUPPORTED_ENGINES",
	} {
		t.Setenv(key, "")
	}
	t.Setenv("DATA_DIR", dataDir)
}

// Zero-config cloud node: only the registration token is set.
// The admin password is generated and persisted 0600, stable
// across restarts (including after the token env is removed),
// and the browser image defaults to the published GHCR image.
func TestCloudModeGeneratesAdminPassword(t *testing.T) {
	dir := t.TempDir()
	clearEnv(t, dir)
	t.Setenv("CLOUD_REGISTRATION_TOKEN", "vtr_test")

	cfg, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.AdminPassword) < 12 {
		t.Fatalf("generated admin password too short: %d", len(cfg.AdminPassword))
	}
	if cfg.BrowserImage != "ghcr.io/veltab/veltab-browser:adryfish-latest" {
		t.Fatalf("BrowserImage = %q", cfg.BrowserImage)
	}
	if cfg.BrowserImageClearcote != "ghcr.io/veltab/veltab-browser:clearcote-latest" {
		t.Fatalf("BrowserImageClearcote = %q", cfg.BrowserImageClearcote)
	}
	if cfg.BrowserImageCamoucat != "ghcr.io/veltab/veltab-browser:camoucat-latest" {
		t.Fatalf("BrowserImageCamoucat = %q", cfg.BrowserImageCamoucat)
	}
	info, err := os.Stat(filepath.Join(dir, adminPasswordFile))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("admin password file mode = %v, want 0600", info.Mode().Perm())
	}

	// Restart with the registration token removed but the
	// persisted cloud state present: same password, no error.
	if err := os.WriteFile(filepath.Join(dir, "cloud-node.json"),
		[]byte(`{"nodeId":"n1","nodeKey":"vtn_x"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("CLOUD_REGISTRATION_TOKEN", "")
	cfg2, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if cfg2.AdminPassword != cfg.AdminPassword {
		t.Fatal("admin password changed across restarts")
	}
}

func TestStandaloneRequiresAdminPassword(t *testing.T) {
	clearEnv(t, t.TempDir())
	if _, err := FromEnv(); err == nil {
		t.Fatal("standalone mode without ADMIN_PASSWORD should fail")
	}
}

func TestCloudModeRejectsShortAdminPassword(t *testing.T) {
	clearEnv(t, t.TempDir())
	t.Setenv("CLOUD_REGISTRATION_TOKEN", "vtr_test")
	t.Setenv("ADMIN_PASSWORD", "short")
	if _, err := FromEnv(); err == nil {
		t.Fatal("short explicit ADMIN_PASSWORD should fail")
	}
}

func TestCloudSupportedEnginesFromEnv(t *testing.T) {
	clearEnv(t, t.TempDir())
	t.Setenv("CLOUD_REGISTRATION_TOKEN", "vtr_test")
	t.Setenv("CLOUD_SUPPORTED_ENGINES", "adryfish")

	cfg, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.CloudSupportedEngines != "adryfish" {
		t.Fatalf("CloudSupportedEngines = %q, want adryfish", cfg.CloudSupportedEngines)
	}
}
