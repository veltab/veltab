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

	"github.com/ExporAI/veltab/internal/audit"
	"github.com/ExporAI/veltab/internal/auth"
	"github.com/ExporAI/veltab/internal/config"
	"github.com/ExporAI/veltab/internal/dockerapi"
	"github.com/ExporAI/veltab/internal/geo"
	"github.com/ExporAI/veltab/internal/httpapi"
	"github.com/ExporAI/veltab/internal/lease"
	"github.com/ExporAI/veltab/internal/profile"
	"github.com/ExporAI/veltab/internal/store"
	"github.com/ExporAI/veltab/internal/watchdog"
	"github.com/ExporAI/veltab/internal/webui"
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
