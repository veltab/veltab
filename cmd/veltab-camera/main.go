// Command veltab-camera is the in-container camera-passthrough
// receiver: it pre-creates the Y4M single-frame slot, serves the
// WebSocket ingestion endpoint (/camera on port 6902), decodes
// incoming JPEG frames to I420 and overwrites the slot in place.
//
// It ships inside the browser image and is started by the
// entrypoint only when the profile has cameraPassthrough enabled
// (CAMERA_PASSTHROUGH=1). On SIGTERM/SIGINT it resets the slot to
// the placeholder black frame before exiting, so a later session
// never opens on a stale frame. See docs/adr/0013.
package main

import (
	"context"
	"flag"
	"log"
	"os"
	"os/signal"
	"syscall"

	"github.com/veltab/veltab/internal/camera"
)

func main() {
	addr := flag.String("addr", "0.0.0.0:6902", "listen address for the ingestion endpoint")
	slotPath := flag.String("slot", "/data/camera/cam.y4m", "Y4M slot file path")
	flag.Parse()

	// The slot must exist with a complete placeholder frame before
	// Chromium starts (a short read crashes its capture process),
	// so create it before serving anything.
	slot, err := camera.CreateSlot(*slotPath)
	if err != nil {
		log.Fatalf("veltab-camera: %v", err)
	}
	defer slot.Close()

	receiver := &camera.Receiver{Slot: slot}
	ctx, stop := signal.NotifyContext(context.Background(),
		syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	log.Printf("veltab-camera: slot %s ready, listening on %s/camera", *slotPath, *addr)
	if err := receiver.Serve(ctx, *addr); err != nil {
		log.Fatalf("veltab-camera: %v", err)
	}
	// Session end: restore the placeholder black frame.
	if err := slot.Reset(); err != nil {
		log.Printf("veltab-camera: reset slot: %v", err)
	}
	log.Printf("veltab-camera: stopped (written=%d dropped-stale=%d dropped-invalid=%d)",
		receiver.Frames.Load(), receiver.DroppedStale.Load(),
		receiver.DroppedInvalid.Load())
	os.Exit(0)
}
