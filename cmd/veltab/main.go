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
	docker := dockerapi.New(cfg.DockerSocket)
	docker.EnsureNetwork(context.Background(), cfg.DockerNetwork)
	leases := lease.NewManager()
	auditLog := audit.Open(cfg.DataDir)
	profiles := &profile.Service{
		Cfg: cfg, Store: st, Docker: docker, Geo: detector,
		Lease: leases, Audit: auditLog,
	}
	cloudCfg := cloudnode.Config{
		APIURL:            cfg.CloudAPIURL,
		RegistrationToken: cfg.CloudRegistrationToken,
		NodeKey:           cfg.CloudNodeKey,
		NodeName:          cfg.CloudNodeName,
		TunnelHostname:    cfg.CloudTunnelHostname,
		Region:            cfg.CloudRegion,
		Capacity:          cfg.CloudCapacity,
	}
	cloud := cloudnode.New(cloudCfg, cfg.DataDir, version)
	nodeKey := ""
	if cloud.Enabled() {
		if err := cloudCfg.Validate(); err != nil {
			return err
		}
		// The node key doubles as the agent API_KEY (the control
		// plane forwards commands with it), so cloud mode owns
		// the key; a conflicting explicit API_KEY is an error.
		nodeKey, err = cloud.EnsureRegistered(context.Background())
		if err != nil {
			return err
		}
		if cfg.APIKeyExplicit && cfg.APIKey != nodeKey {
			return fmt.Errorf("API_KEY conflicts with the cloud node key; unset API_KEY in cloud mode")
		}
		cfg.APIKey = nodeKey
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
		Auth:  auth.NewService(cfg.AdminPassword, cfg.APIKey),
		Audit: auditLog,
		UI:    ui,
	}
	ctx, stop := signal.NotifyContext(context.Background(),
		syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go watchdog.Run(ctx, cfg, st, profiles, docker, leases, auditLog)
	if cloud.Enabled() {
		go cloud.Run(ctx, nodeKey)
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
