// Package config loads agent configuration from the environment.
package config

import (
	"errors"
	"os"
	"strconv"

	"github.com/veltab/veltab/internal/contract"
)

// Config is the complete runtime configuration of the agent.
type Config struct {
	ListenAddr      string
	AdminPassword   string
	APIKey          string
	BrowserImage    string
	BrowserPlatform string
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
	CloudRegion            string
	CloudCapacity          int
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
		BrowserImage:           envOr("BROWSER_IMAGE", "veltab-browser:latest"),
		BrowserPlatform:        envOr("BROWSER_PLATFORM", "linux/amd64"),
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
		CloudRegion:            os.Getenv("CLOUD_REGION"),
		CloudCapacity:          envInt("CLOUD_CAPACITY_PROFILES", 8),
		APIKeyExplicit:         os.Getenv("API_KEY") != "",
		AllowPrivateProxy:      envBool("ALLOW_PRIVATE_PROXY", false),
		TrustProxyHeaders:      envBool("TRUST_PROXY_HEADERS", true),
		ContainerMemoryMB:      envInt("CONTAINER_MEMORY_MB", 2048),
		ContainerCPUs:          envFloat("CONTAINER_CPUS", 2),
		ContainerPIDsLimit:     envInt("CONTAINER_PIDS_LIMIT", 512),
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
