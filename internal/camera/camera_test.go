package camera

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/jpeg"
	"math/rand"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func jpegOf(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func solid(w, h int, c color.RGBA) image.Image {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	return img
}

func TestSlotLayoutAndPlaceholder(t *testing.T) {
	path := filepath.Join(t.TempDir(), "camera", "cam.y4m")
	slot, err := CreateSlot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer slot.Close()
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() != FileSize {
		t.Fatalf("slot size = %d, want %d", info.Size(), FileSize)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(raw, header) {
		t.Fatalf("slot does not start with Y4M header: %q", raw[:32])
	}
	if string(raw[len(header):len(header)+len(frameMarker)]) != frameMarker {
		t.Fatal("missing FRAME marker")
	}
	frame, err := slot.ReadFrame()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(frame, BlackFrame()) {
		t.Fatal("initial frame is not the black placeholder")
	}
}

func TestConvertSolidColors(t *testing.T) {
	// BT.601 limited range: black Y=16/U=V=128, white Y=235.
	black := Convert(solid(640, 480, color.RGBA{0, 0, 0, 255}))
	if black[0] != 16 || black[Width*Height] != 128 {
		t.Fatalf("black: Y=%d U=%d, want 16/128", black[0], black[Width*Height])
	}
	white := Convert(solid(640, 480, color.RGBA{255, 255, 255, 255}))
	if white[0] < 233 || white[0] > 237 {
		t.Fatalf("white: Y=%d, want ~235", white[0])
	}
	red := Convert(solid(320, 240, color.RGBA{255, 0, 0, 255}))
	// Red: Y ~= 0.257*255+16 = 81.5, V ~= 0.439*255+128 = 240.
	if red[0] < 78 || red[0] > 85 {
		t.Fatalf("red: Y=%d, want ~82", red[0])
	}
	v := red[Width*Height+Width*Height/4]
	if v < 235 || v > 245 {
		t.Fatalf("red: V=%d, want ~240", v)
	}
}

func TestConvertCropsAndScales(t *testing.T) {
	// A wide image whose left half is black and right half white:
	// center-cropping to 4:3 keeps the boundary at the middle, so
	// the left edge stays black and the right edge white.
	img := image.NewRGBA(image.Rect(0, 0, 1280, 480))
	for y := 0; y < 480; y++ {
		for x := 0; x < 1280; x++ {
			c := color.RGBA{0, 0, 0, 255}
			if x >= 640 {
				c = color.RGBA{255, 255, 255, 255}
			}
			img.SetRGBA(x, y, c)
		}
	}
	frame := Convert(img)
	if frame[0] != 16 {
		t.Fatalf("left edge Y=%d, want 16 (black)", frame[0])
	}
	if frame[Width-1] < 230 {
		t.Fatalf("right edge Y=%d, want ~235 (white)", frame[Width-1])
	}
	if len(frame) != FrameBytes {
		t.Fatalf("frame size = %d, want %d", len(frame), FrameBytes)
	}
}

func TestWriteFrameKeepsFileSize(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cam.y4m")
	slot, err := CreateSlot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer slot.Close()
	frame := Convert(solid(640, 480, color.RGBA{255, 255, 255, 255}))
	if err := slot.WriteFrame(frame); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() != FileSize {
		t.Fatalf("size after write = %d, want %d (slot must never change size)", info.Size(), FileSize)
	}
	got, err := slot.ReadFrame()
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, frame) {
		t.Fatal("frame read back differs from frame written")
	}
	if err := slot.WriteFrame(make([]byte, 100)); err == nil {
		t.Fatal("short frame accepted")
	}
}

func TestConcurrentWritesAreSafe(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cam.y4m")
	slot, err := CreateSlot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer slot.Close()
	frames := [][]byte{
		Convert(solid(64, 48, color.RGBA{255, 0, 0, 255})),
		Convert(solid(64, 48, color.RGBA{0, 0, 255, 255})),
		BlackFrame(),
	}
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			for j := 0; j < 25; j++ {
				if err := slot.WriteFrame(frames[(n+j)%len(frames)]); err != nil {
					t.Error(err)
				}
			}
		}(i)
	}
	wg.Wait()
	info, _ := os.Stat(path)
	if info.Size() != FileSize {
		t.Fatalf("size = %d after concurrent writes", info.Size())
	}
	got, err := slot.ReadFrame()
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range frames {
		if bytes.Equal(got, want) {
			return
		}
	}
	t.Fatal("final frame is a torn mix of concurrent writes")
}

func TestReceiverDropsBadFramesAndKeepsServing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cam.y4m")
	slot, err := CreateSlot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer slot.Close()
	receiver := &Receiver{Slot: slot}
	server := httptest.NewServer(receiver.Handler())
	defer server.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	wsURL := "ws" + server.URL[len("http"):] + "/camera"
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.CloseNow()

	// A garbage binary message and a text message are dropped,
	// not fatal.
	if err := conn.Write(ctx, websocket.MessageBinary, []byte("not a jpeg")); err != nil {
		t.Fatal(err)
	}
	if err := conn.Write(ctx, websocket.MessageText, []byte("hello")); err != nil {
		t.Fatal(err)
	}
	// A valid JPEG lands in the slot.
	red := jpegOf(t, solid(640, 480, color.RGBA{255, 0, 0, 255}))
	if err := conn.Write(ctx, websocket.MessageBinary, red); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if receiver.Frames.Load() == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if receiver.Frames.Load() != 1 {
		t.Fatalf("accepted frames = %d, want 1", receiver.Frames.Load())
	}
	// Both bad messages are dropped, never fatal. The garbage
	// binary may be counted invalid (worker decoded and rejected
	// it) or stale (the red frame replaced it before the worker
	// reached it) — latest-wins makes either correct; together
	// they must account for exactly the two bad messages.
	deadline = time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if receiver.DroppedInvalid.Load()+receiver.DroppedStale.Load() == 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if got := receiver.DroppedInvalid.Load() + receiver.DroppedStale.Load(); got != 2 {
		t.Fatalf("dropped-invalid + dropped-stale = %d, want 2", got)
	}
	if receiver.DroppedInvalid.Load() < 1 {
		t.Fatal("text message was not counted invalid")
	}
	frame, err := slot.ReadFrame()
	if err != nil {
		t.Fatal(err)
	}
	if frame[0] < 70 || frame[0] > 95 {
		t.Fatalf("slot Y = %d after red frame, want ~82", frame[0])
	}
	info, _ := os.Stat(path)
	if info.Size() != FileSize {
		t.Fatalf("slot size changed: %d", info.Size())
	}
}

func TestDecodeJPEGRejectsGarbage(t *testing.T) {
	if _, err := DecodeJPEG([]byte("definitely not jpeg")); err == nil {
		t.Fatal("garbage accepted as JPEG")
	}
}

func TestLatestFrameQueueKeepsOnlyNewest(t *testing.T) {
	q := newLatestFrameQueue()
	replaced := 0
	for i := 0; i < 100; i++ {
		if q.offer([]byte{byte(i)}) {
			replaced++
		}
	}
	// Nobody consumed while 100 frames arrived: 99 were replaced
	// in the one-deep pending slot, only the newest survives.
	if replaced != 99 {
		t.Fatalf("replaced = %d, want 99", replaced)
	}
	data, ok := q.take()
	if !ok || len(data) != 1 || data[0] != 99 {
		t.Fatalf("take = %v, %v; want [99], true", data, ok)
	}
	q.close()
	if _, ok := q.take(); ok {
		t.Fatal("take after drain and close returned a frame")
	}
}

func TestLatestFrameQueueCloseDeliversPendingFrame(t *testing.T) {
	q := newLatestFrameQueue()
	q.offer([]byte{7})
	q.close()
	// The pending frame is delivered before exhaustion, so a
	// session freezes on its newest frame.
	data, ok := q.take()
	if !ok || len(data) != 1 || data[0] != 7 {
		t.Fatalf("take = %v, %v; want [7], true", data, ok)
	}
	if _, ok := q.take(); ok {
		t.Fatal("second take returned a frame")
	}
	if q.offer([]byte{8}) {
		t.Fatal("offer after close reported a replacement")
	}
}

// noisyJPEG is a high-entropy frame: expensive to decode and
// convert, like a real camera image (solid colours compress to
// almost nothing and would understate the worker's cost).
func noisyJPEG(t *testing.T, seed int64) []byte {
	t.Helper()
	rnd := rand.New(rand.NewSource(seed))
	img := image.NewRGBA(image.Rect(0, 0, 640, 480))
	for i := range img.Pix {
		img.Pix[i] = byte(rnd.Intn(256))
	}
	return jpegOf(t, img)
}

func dialCamera(t *testing.T, server *httptest.Server) *websocket.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	wsURL := "ws" + server.URL[len("http"):] + "/camera"
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatal(err)
	}
	return conn
}

func TestReceiverFloodWritesOnlyLatest(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cam.y4m")
	slot, err := CreateSlot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer slot.Close()
	receiver := &Receiver{Slot: slot}
	server := httptest.NewServer(receiver.Handler())
	defer server.Close()
	// Payloads are encoded before the write context exists:
	// encoding 99 noisy frames is itself slow on a small CPU
	// and must not eat the write budget.
	const flooded = 99
	payloads := make([][]byte, 0, flooded)
	for i := 0; i < flooded; i++ {
		payloads = append(payloads, noisyJPEG(t, int64(i+1)))
	}
	white := jpegOf(t, solid(640, 480, color.RGBA{255, 255, 255, 255}))

	conn := dialCamera(t, server)
	defer conn.CloseNow()

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	// 99 noisy frames far faster than the worker can decode,
	// one garbage frame in the middle, then a white finisher.
	for i, payload := range payloads {
		if err := conn.Write(ctx, websocket.MessageBinary, payload); err != nil {
			t.Fatal(err)
		}
		if i == 49 {
			if err := conn.Write(ctx, websocket.MessageBinary, []byte("not a jpeg")); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := conn.Write(ctx, websocket.MessageBinary, white); err != nil {
		t.Fatal(err)
	}
	// Every message is accounted exactly once: written, replaced
	// as stale before the worker reached it, or rejected as
	// invalid (the garbage frame lands in stale or invalid
	// depending on whether the worker reached it first). The
	// counters settling at the message count proves the pipeline
	// drained to the newest frame instead of queuing the flood
	// FIFO-style — and that nothing is left in flight.
	const messages = flooded + 2 // noisy frames + garbage + white
	accounted := func() int64 {
		return receiver.Frames.Load() + receiver.DroppedStale.Load() +
			receiver.DroppedInvalid.Load()
	}
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		if accounted() == messages {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	written, stale := receiver.Frames.Load(), receiver.DroppedStale.Load()
	if accounted() != messages {
		t.Fatalf("written(%d) + stale(%d) + invalid(%d) = %d, want %d",
			written, stale, receiver.DroppedInvalid.Load(), accounted(), messages)
	}
	if stale == 0 {
		t.Fatal("no frame dropped stale under a 100-frame flood; latest-wins is not engaged")
	}
	if written >= flooded+1 {
		t.Fatalf("written = %d, want < %d under flood", written, flooded+1)
	}
	if receiver.DroppedInvalid.Load() > 1 {
		t.Fatalf("dropped-invalid = %d, want at most 1 (the garbage frame)",
			receiver.DroppedInvalid.Load())
	}
	// The slot holds the newest frame (white), not a backlog
	// straggler, and the bad frame did not disturb later frames.
	frame, err := slot.ReadFrame()
	if err != nil {
		t.Fatal(err)
	}
	if frame[0] < 230 {
		t.Fatalf("slot Y = %d after flood, want ~235 (latest white frame)", frame[0])
	}
	info, _ := os.Stat(path)
	if info.Size() != FileSize {
		t.Fatalf("slot size changed: %d", info.Size())
	}
}

func TestReceiverWritesEveryFrameAtNormalRate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cam.y4m")
	slot, err := CreateSlot(path)
	if err != nil {
		t.Fatal(err)
	}
	defer slot.Close()
	receiver := &Receiver{Slot: slot}
	server := httptest.NewServer(receiver.Handler())
	defer server.Close()
	conn := dialCamera(t, server)
	defer conn.CloseNow()

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	// Paced like the real console (well under 30 fps): wait for
	// each frame to land before sending the next. Latest-wins
	// must not turn into random drops here.
	colors := []color.RGBA{
		{255, 0, 0, 255},
		{0, 255, 0, 255},
		{0, 0, 255, 255},
		{255, 255, 255, 255},
		{0, 0, 0, 255},
	}
	for i, c := range colors {
		if err := conn.Write(ctx, websocket.MessageBinary, jpegOf(t, solid(640, 480, c))); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(5 * time.Second)
		for time.Now().Before(deadline) && receiver.Frames.Load() != int64(i+1) {
			time.Sleep(5 * time.Millisecond)
		}
		if receiver.Frames.Load() != int64(i+1) {
			t.Fatalf("after frame %d: written = %d", i, receiver.Frames.Load())
		}
	}
	if receiver.DroppedStale.Load() != 0 {
		t.Fatalf("dropped-stale = %d at normal rate, want 0", receiver.DroppedStale.Load())
	}
	if receiver.DroppedInvalid.Load() != 0 {
		t.Fatalf("dropped-invalid = %d, want 0", receiver.DroppedInvalid.Load())
	}
}
