package camera

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// MaxJPEGBytes bounds one ingested frame message. A 640x480 JPEG
// is far below this; the cap only stops abuse.
const MaxJPEGBytes = 2 << 20

// Receiver accepts JPEG frames over a WebSocket and writes them
// into the slot. Protocol: one binary message = one complete JPEG
// frame (<=480p recommended). Bad frames are dropped and counted,
// never fatal: the connection and the process survive them.
type Receiver struct {
	Slot    *Slot
	Frames  atomic.Int64 // accepted frames written to the slot
	Dropped atomic.Int64 // rejected messages (bad JPEG, wrong type)
}

// Handler serves the ingestion endpoint: GET /camera (WebSocket).
func (r *Receiver) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/camera", r.handleCamera)
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	return mux
}

func (r *Receiver) handleCamera(w http.ResponseWriter, req *http.Request) {
	conn, err := websocket.Accept(w, req, &websocket.AcceptOptions{
		// The only legitimate caller is the local gateway proxying
		// for the profile's owner; origin checks happen there.
		InsecureSkipVerify: true,
	})
	if err != nil {
		log.Printf("camera: accept: %v", err)
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(MaxJPEGBytes)
	ctx := req.Context()
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			// Client went away or sent an oversized message: the
			// session freezes on the last frame (spike-verified
			// behaviour); nothing to clean up here.
			return
		}
		if typ != websocket.MessageBinary {
			r.Dropped.Add(1)
			continue
		}
		img, err := DecodeJPEG(data)
		if err != nil {
			r.Dropped.Add(1)
			continue
		}
		if err := r.Slot.WriteFrame(Convert(img)); err != nil {
			r.Dropped.Add(1)
			log.Printf("camera: write frame: %v", err)
			continue
		}
		r.Frames.Add(1)
	}
}

// Serve runs the receiver HTTP server on addr until ctx is done.
func (r *Receiver) Serve(ctx context.Context, addr string) error {
	server := &http.Server{
		Addr:              addr,
		Handler:           r.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	errCh := make(chan error, 1)
	go func() { errCh <- server.ListenAndServe() }()
	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = server.Shutdown(shutdownCtx)
		return nil
	case err := <-errCh:
		if err == http.ErrServerClosed {
			return nil
		}
		return fmt.Errorf("camera receiver serve: %w", err)
	}
}
