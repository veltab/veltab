// Package config loads agent configuration from the environment.
package config

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/veltab/veltab/internal/contract"
)

// Config is the complete runtime configuration of the agent.
type Config struct {
	ListenAddr            string
	AdminPassword         string
	APIKey                string
	BrowserImage          string
	BrowserImageClearcote string
	BrowserImageCamoucat  string
	BrowserPlatform       string
	// QualityTier caps the KasmVNC server encoding for every
	// profile container this agent starts: "smooth" (server-side
	// quality/frame-rate cap, client override disabled) or
	// "clear" (native quality; the player shell may switch
	// client-side within the cap). Cloud sets it per plan.
	QualityTier     string
	DockerNetwork   string
	DockerSocket    string
	DataDir         string
	GeoDetectURL    string
	IdleStopMinutes int
	BackupHours     int
	BackupPassword  string
	BackupKeep      int
	NotifyWebhook   string
	// Cloud mode (Veltab Cloud node): see internal/cloudnode.
	CloudAPIURL            string
	CloudRegistrationToken string
	CloudNodeKey           string
	CloudNodeName          string
	CloudTunnelHostname    string
	CloudTunnelToken       string
	CloudflaredPath        string
	CloudRegion            string
	CloudCapacity          int
	CloudSupportedEngines  string
	// APIKeyExplicit records whether API_KEY was set in the
	// environment (cloud mode owns the key otherwise).
	APIKeyExplicit bool
	// Security & resource limits.
	AllowPrivateProxy  bool
	TrustProxyHeaders  bool
	ContainerMemoryMB  int
	ContainerCPUs      float64
	ContainerPIDsLimit int
}

// FromEnv reads configuration, applying production defaults.
func FromEnv() (Config, error) {
	cfg := Config{
		ListenAddr:             envOr("LISTEN_ADDR", ":8080"),
		AdminPassword:          os.Getenv("ADMIN_PASSWORD"),
		APIKey:                 os.Getenv("API_KEY"),
		BrowserImage:           envOr("BROWSER_IMAGE", "ghcr.io/veltab/veltab-browser:adryfish-latest"),
		BrowserImageClearcote:  envOr("BROWSER_IMAGE_CLEARCOTE", "ghcr.io/veltab/veltab-browser:clearcote-latest"),
		BrowserImageCamoucat:   envOr("BROWSER_IMAGE_CAMOUCAT", "ghcr.io/veltab/veltab-browser:camoucat-latest"),
		BrowserPlatform:        envOr("BROWSER_PLATFORM", "linux/amd64"),
		QualityTier:            envOr("QUALITY_TIER", "clear"),
		DockerNetwork:          envOr("DOCKER_NETWORK", "fp-net"),
		DockerSocket:           envOr("DOCKER_SOCKET", "/var/run/docker.sock"),
		DataDir:                envOr("DATA_DIR", "/data"),
		GeoDetectURL:           envOr("GEO_DETECT_URL", "https://ip.hydrz.cn/"),
		IdleStopMinutes:        envInt("IDLE_STOP_MINUTES", contract.IdleStopMinutes),
		BackupHours:            envInt("BACKUP_INTERVAL_HOURS", 24),
		BackupPassword:         os.Getenv("BACKUP_PASSWORD"),
		BackupKeep:             envInt("BACKUP_KEEP", 7),
		NotifyWebhook:          os.Getenv("NOTIFY_WEBHOOK"),
		CloudAPIURL:            envOr("CLOUD_API_URL", "https://veltab.app/api"),
		CloudRegistrationToken: os.Getenv("CLOUD_REGISTRATION_TOKEN"),
		CloudNodeKey:           os.Getenv("CLOUD_NODE_KEY"),
		CloudNodeName:          os.Getenv("CLOUD_NODE_NAME"),
		CloudTunnelHostname:    os.Getenv("CLOUD_TUNNEL_HOSTNAME"),
		CloudTunnelToken:       os.Getenv("CLOUD_TUNNEL_TOKEN"),
		CloudflaredPath:        envOr("CLOUDFLARED_PATH", "cloudflared"),
		CloudRegion:            os.Getenv("CLOUD_REGION"),
		CloudCapacity:          envInt("CLOUD_CAPACITY_PROFILES", 8),
		CloudSupportedEngines:  os.Getenv("CLOUD_SUPPORTED_ENGINES"),
		APIKeyExplicit:         os.Getenv("API_KEY") != "",
		AllowPrivateProxy:      envBool("ALLOW_PRIVATE_PROXY", false),
		TrustProxyHeaders:      envBool("TRUST_PROXY_HEADERS", true),
		ContainerMemoryMB:      envInt("CONTAINER_MEMORY_MB", 2048),
		ContainerCPUs:          envFloat("CONTAINER_CPUS", 2),
		ContainerPIDsLimit:     envInt("CONTAINER_PIDS_LIMIT", 512),
	}
	if cfg.AdminPassword == "" && cfg.cloudMode() {
		// Zero-config cloud node: the operator only supplies
		// CLOUD_REGISTRATION_TOKEN. Generate the local admin
		// password once and persist it (0600) so sessions stay
		// stable across restarts; set ADMIN_PASSWORD to choose
		// one and enable local console login.
		password, err := loadOrGenerateAdminPassword(cfg.DataDir)
		if err != nil {
			return cfg, err
		}
		cfg.AdminPassword = password
	}
	if cfg.QualityTier != "smooth" && cfg.QualityTier != "clear" {
		return cfg, fmt.Errorf("QUALITY_TIER must be smooth or clear, got %q", cfg.QualityTier)
	}
	if len(cfg.AdminPassword) < 12 {
		return cfg, errors.New("ADMIN_PASSWORD must be set and at least 12 characters")
	}
	if cfg.APIKey == "" {
		cfg.APIKey = cfg.AdminPassword
	}
	return cfg, nil
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return fallback
}

func envFloat(key string, fallback float64) float64 {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.ParseFloat(v, 64); err == nil {
			return n
		}
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	if v := os.Getenv(key); v != "" {
		if b, err := strconv.ParseBool(v); err == nil {
			return b
		}
	}
	return fallback
}

// cloudMode reports whether the agent runs as a Veltab Cloud
// node: configured now, or registered before (persisted state,
// registration token env since removed).
func (c Config) cloudMode() bool {
	if c.CloudRegistrationToken != "" || c.CloudNodeKey != "" {
		return true
	}
	_, err := os.Stat(filepath.Join(c.DataDir, "cloud-node.json"))
	return err == nil
}

const adminPasswordFile = "admin-password"

// loadOrGenerateAdminPassword returns the persisted generated
// admin password, creating it (0600) on first use.
func loadOrGenerateAdminPassword(dataDir string) (string, error) {
	path := filepath.Join(dataDir, adminPasswordFile)
	if raw, err := os.ReadFile(path); err == nil {
		if password := strings.TrimSpace(string(raw)); len(password) >= 12 {
			return password, nil
		}
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("generate admin password: %w", err)
	}
	password := base64.RawURLEncoding.EncodeToString(raw)
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return "", fmt.Errorf("persist admin password: %w", err)
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(password+"\n"), 0o600); err != nil {
		return "", fmt.Errorf("persist admin password: %w", err)
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return "", fmt.Errorf("persist admin password: %w", err)
	}
	if err := os.Rename(tmp, path); err != nil {
		return "", fmt.Errorf("persist admin password: %w", err)
	}
	return password, nil
}
