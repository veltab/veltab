package camera

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"sync"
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
//
// The frame pipeline is latest-wins, never a queue: a camera
// frame's value is only in being current, so the read loop and
// the decode/write worker share a single pending slot (see
// latestFrameQueue). The reader never waits on decode — it keeps
// draining the socket and replaces any frame the worker has not
// picked up yet, counting the replaced frame as dropped-stale.
// Under a flood the backlog is therefore at most one frame and
// the stream freezes on the newest frame the moment the sender
// stops, instead of replaying minutes of stale FIFO backlog
// (the pre-v0.5.6 behaviour, measured in production with an
// unthrottled source). At a normal <=30 fps the worker is faster
// than the arrival rate, the pending slot is empty on every
// arrival, and every frame is written.
type Receiver struct {
	Slot *Slot
	// Frames counts frames decoded and written to the slot.
	Frames atomic.Int64
	// DroppedStale counts valid frames replaced in the pending
	// slot before the worker could decode them (latest-wins).
	DroppedStale atomic.Int64
	// DroppedInvalid counts rejected messages: non-binary
	// messages, undecodable JPEGs, and frames the slot refused.
	DroppedInvalid atomic.Int64
}

// latestFrameQueue is a one-deep mailbox between the socket
// reader and the decode worker. offer never blocks: it stores
// the frame as the pending one, reporting whether it replaced a
// frame the worker had not taken yet. take blocks until a frame
// is pending or the queue is closed; a frame still pending at
// close is delivered before take reports exhaustion, so a
// session ends on its newest frame.
type latestFrameQueue struct {
	mu      sync.Mutex
	cond    sync.Cond
	pending []byte
	closed  bool
}

func newLatestFrameQueue() *latestFrameQueue {
	q := &latestFrameQueue{}
	q.cond.L = &q.mu
	return q
}

// offer stores data as the pending frame. It returns true when
// an earlier, still-unprocessed frame was replaced (dropped
// stale). After close, offers are refused and report no
// replacement.
func (q *latestFrameQueue) offer(data []byte) (replaced bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.closed {
		return false
	}
	replaced = q.pending != nil
	q.pending = data
	q.cond.Signal()
	return replaced
}

// take returns the pending frame, waiting for one to arrive.
// The second result is false only once the queue is closed and
// drained.
func (q *latestFrameQueue) take() ([]byte, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for q.pending == nil && !q.closed {
		q.cond.Wait()
	}
	if q.pending == nil {
		return nil, false
	}
	data := q.pending
	q.pending = nil
	return data, true
}

// close marks the queue finished: take drains the last pending
// frame, then reports exhaustion.
func (q *latestFrameQueue) close() {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.closed = true
	q.cond.Broadcast()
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

	queue := newLatestFrameQueue()
	workerDone := make(chan struct{})
	go func() {
		defer close(workerDone)
		r.consumeFrames(queue)
	}()

	ctx := req.Context()
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			// Client went away or sent an oversized message: the
			// session freezes on the last frame (spike-verified
			// behaviour). Close the queue and let the worker write
			// the newest pending frame before returning, so the
			// frozen frame is the latest one received.
			queue.close()
			<-workerDone
			return
		}
		if typ != websocket.MessageBinary {
			r.DroppedInvalid.Add(1)
			continue
		}
		if queue.offer(data) {
			r.DroppedStale.Add(1)
		}
	}
}

// consumeFrames is the decode/write worker: it takes frames from
// the queue one at a time and writes each into the slot. It is
// the only consumer, so at most one frame is ever in flight and
// one more pending — never a backlog.
func (r *Receiver) consumeFrames(queue *latestFrameQueue) {
	for {
		data, ok := queue.take()
		if !ok {
			return
		}
		img, err := DecodeJPEG(data)
		if err != nil {
			r.DroppedInvalid.Add(1)
			continue
		}
		if err := r.Slot.WriteFrame(Convert(img)); err != nil {
			r.DroppedInvalid.Add(1)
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
