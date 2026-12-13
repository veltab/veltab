// Command veltab is the Veltab node agent: management UI, REST
// API, MCP server, takeover/CDP proxy, and profile watchdog in one
// binary. See docs/specs/0001-node-agent.md.
package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/auth"
	"github.com/veltab/veltab/internal/cloudnode"
	"github.com/veltab/veltab/internal/config"
	"github.com/veltab/veltab/internal/dockerapi"
	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/httpapi"
	"github.com/veltab/veltab/internal/lease"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
	"github.com/veltab/veltab/internal/watchdog"
	"github.com/veltab/veltab/internal/webui"
)

var version = "dev"

func main() {
	if len(os.Args) > 1 && os.Args[1] == "version" {
		fmt.Println("veltab", version)
		return
	}
	if len(os.Args) > 1 && os.Args[1] != "serve" {
		fmt.Fprintf(os.Stderr, "usage: veltab [serve|version]\n")
		os.Exit(2)
	}
	if err := run(); err != nil {
		log.Fatalf("veltab: %v", err)
	}
}

func run() error {
	cfg, err := config.FromEnv()
	if err != nil {
		return err
	}
	st, err := store.Open(cfg.DataDir)
	if err != nil {
		return err
	}
	detector, err := geo.NewDetector(cfg.GeoDetectURL)
	if err != nil {
		return err
	}
	detector.AllowPrivateProxy = cfg.AllowPrivateProxy
	docker := dockerapi.New(cfg.DockerSocket)
	docker.EnsureNetwork(context.Background(), cfg.DockerNetwork)
	leases := lease.NewManager()
	auditLog := audit.Open(cfg.DataDir)
	profiles := &profile.Service{
		Cfg: cfg, Store: st, Docker: docker, Geo: detector,
		Lease: leases, Audit: auditLog,
	}
	authSvc := auth.NewService(cfg.AdminPassword, cfg.APIKey)
	cloudCfg := cloudnode.Config{
		APIURL:            cfg.CloudAPIURL,
		RegistrationToken: cfg.CloudRegistrationToken,
		NodeKey:           cfg.CloudNodeKey,
		NodeName:          cfg.CloudNodeName,
		TunnelHostname:    cfg.CloudTunnelHostname,
		TunnelToken:       cfg.CloudTunnelToken,
		CloudflaredPath:   cfg.CloudflaredPath,
		Region:            cfg.CloudRegion,
		Capacity:          cfg.CloudCapacity,
		ChromeVersion:     httpapi.BrowserVersion,
	}
	cloud := cloudnode.New(cloudCfg, cfg.DataDir, version)
	if cloud.Enabled() {
		if err := cloud.Validate(); err != nil {
			return err
		}
		// Cloud mode owns the API key: the node key becomes the
		// agent API_KEY once registration completes (see
		// auth.SetCloudNodeKey). A different explicit API_KEY
		// would be silently overridden, so reject it up front.
		if cfg.APIKeyExplicit && cfg.APIKey != cfg.CloudNodeKey {
			return fmt.Errorf("API_KEY must not be set in cloud mode: " +
				"the Veltab Cloud node key is used as the agent API key")
		}
		if !cfg.APIKeyExplicit {
			// No API key until the node key arrives; do not let
			// the admin-password fallback act as one meanwhile.
			authSvc.SetAPIKey("")
		}
		cloud.RunningProfiles = func(ctx context.Context) int {
			running := 0
			for _, p := range st.Profiles() {
				if profiles.Status(ctx, p).Running {
					running++
				}
			}
			return running
		}
	}
	ui, err := webui.Handler()
	if err != nil {
		return err
	}
	server := &httpapi.Server{
		Cfg: cfg, Store: st, Profiles: profiles, Docker: docker,
		Geo: detector, Lease: leases,
		Auth:  authSvc,
		Audit: auditLog,
		UI:    ui,
	}
	ctx, stop := signal.NotifyContext(context.Background(),
		syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go watchdog.Run(ctx, cfg, st, profiles, docker, leases, auditLog)
	if cloud.Enabled() {
		go cloud.RunWithRegistration(ctx, authSvc.SetCloudNodeKey)
	}

	httpServer := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           server.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
	}()
	log.Printf("veltab %s listening on %s, image=%s network=%s",
		version, cfg.ListenAddr, cfg.BrowserImage, cfg.DockerNetwork)
	if err := httpServer.ListenAndServe(); err != http.ErrServerClosed {
		return err
	}
	return nil
}
