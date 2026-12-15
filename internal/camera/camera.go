// Package camera implements the camera-passthrough frame sink:
// a single-frame Y4M slot file that Chromium's fake video capture
// device (--use-file-for-fake-video-capture) loops over, plus the
// JPEG -> I420 conversion that feeds it.
//
// The slot discipline comes from the 2026-12-15 spike (see
// docs/adr/0013): Chromium's Y4M parser reads with positioned reads
// and CHECK-fails on short reads, so the slot file is created once
// with a complete placeholder frame, is preallocated to its final
// size, and is only ever overwritten in place (pwrite) at the frame
// offset. It is never truncated and its size never changes.
package camera

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"os"
	"path/filepath"
	"sync"
)

// Fixed MVP geometry: 640x480 at a nominal 30 fps.
const (
	Width  = 640
	Height = 480
	FPS    = 30
)

// FrameBytes is the size of one I420 frame at Width x Height.
const FrameBytes = Width * Height * 3 / 2

// headerText is the Y4M file header for the fixed MVP geometry
// (640x480, 30 fps). C420jpeg matches Chromium's parser
// expectations for planar 4:2:0.
const headerText = "YUV4MPEG2 W640 H480 F30:1 Ip A1:1 C420jpeg\n"

var header = []byte(headerText)

const frameMarker = "FRAME\n"

// FrameOffset is the byte offset of the I420 frame inside the slot.
const FrameOffset = int64(len(headerText) + len(frameMarker))

// FileSize is the exact size of a valid slot file.
const FileSize = FrameOffset + FrameBytes

// BlackFrame returns one I420 frame of solid black in BT.601
// limited range (Y=16, U=V=128) — the placeholder shown before the
// first real frame arrives and restored when a session ends.
func BlackFrame() []byte {
	frame := make([]byte, FrameBytes)
	for i := 0; i < Width*Height; i++ {
		frame[i] = 16
	}
	for i := Width * Height; i < FrameBytes; i++ {
		frame[i] = 128
	}
	return frame
}

// Slot is the single-frame Y4M slot file. WriteFrame is safe for
// concurrent callers; frames are serialized so a reader (Chromium)
// can observe at most one torn frame, never a size change.
type Slot struct {
	mu   sync.Mutex
	file *os.File
	path string
}

// CreateSlot (re)creates the slot file at path with the placeholder
// black frame. Any existing file is replaced exactly once, here,
// before Chromium starts; after this call the file is only ever
// overwritten in place.
func CreateSlot(path string) (*Slot, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("create camera slot dir: %w", err)
	}
	content := make([]byte, 0, FileSize)
	content = append(content, header...)
	content = append(content, frameMarker...)
	content = append(content, BlackFrame()...)
	if err := os.WriteFile(path, content, 0o644); err != nil {
		return nil, fmt.Errorf("write camera slot: %w", err)
	}
	return OpenSlot(path)
}

// OpenSlot opens an existing slot file without truncating it and
// verifies its size.
func OpenSlot(path string) (*Slot, error) {
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return nil, fmt.Errorf("open camera slot: %w", err)
	}
	info, err := file.Stat()
	if err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("stat camera slot: %w", err)
	}
	if info.Size() != FileSize {
		_ = file.Close()
		return nil, fmt.Errorf("camera slot size = %d, want %d", info.Size(), FileSize)
	}
	return &Slot{file: file, path: path}, nil
}

// Path returns the slot file path.
func (s *Slot) Path() string { return s.path }

// WriteFrame overwrites the frame region in place with one I420
// frame (exactly FrameBytes). The file size never changes.
func (s *Slot) WriteFrame(frame []byte) error {
	if len(frame) != FrameBytes {
		return fmt.Errorf("frame size = %d, want %d", len(frame), FrameBytes)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	_, err := s.file.WriteAt(frame, FrameOffset)
	if err != nil {
		return fmt.Errorf("write camera frame: %w", err)
	}
	return nil
}

// Reset restores the placeholder black frame (session end).
func (s *Slot) Reset() error { return s.WriteFrame(BlackFrame()) }

// ReadFrame returns the current frame bytes (tests and probes).
func (s *Slot) ReadFrame() ([]byte, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	frame := make([]byte, FrameBytes)
	if _, err := s.file.ReadAt(frame, FrameOffset); err != nil {
		return nil, fmt.Errorf("read camera frame: %w", err)
	}
	return frame, nil
}

// Close closes the slot file.
func (s *Slot) Close() error { return s.file.Close() }

// DecodeJPEG decodes one complete JPEG frame. Oversized or
// degenerate images are rejected so a hostile sender cannot make
// the receiver allocate unbounded memory.
func DecodeJPEG(data []byte) (image.Image, error) {
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("decode jpeg config: %w", err)
	}
	if cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width > 4096 || cfg.Height > 4096 {
		return nil, fmt.Errorf("jpeg dimensions %dx%d out of range", cfg.Width, cfg.Height)
	}
	img, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("decode jpeg: %w", err)
	}
	return img, nil
}

// Convert renders img into one 640x480 I420 frame: the source is
// center-cropped to 4:3, bilinear-scaled to 640x480, and converted
// with BT.601 limited-range coefficients; chroma is the 2x2 block
// average, as 4:2:0 requires.
func Convert(img image.Image) []byte {
	rgb := scaleToRGB(img)
	frame := make([]byte, FrameBytes)
	yPlane := frame[:Width*Height]
	uPlane := frame[Width*Height : Width*Height+Width*Height/4]
	vPlane := frame[Width*Height+Width*Height/4:]
	for y := 0; y < Height; y++ {
		for x := 0; x < Width; x++ {
			r, g, b := rgb[y][x][0], rgb[y][x][1], rgb[y][x][2]
			yPlane[y*Width+x] = clamp8(0.257*float64(r) + 0.504*float64(g) + 0.098*float64(b) + 16)
		}
	}
	for cy := 0; cy < Height/2; cy++ {
		for cx := 0; cx < Width/2; cx++ {
			var sr, sg, sb float64
			for dy := 0; dy < 2; dy++ {
				for dx := 0; dx < 2; dx++ {
					px := rgb[cy*2+dy][cx*2+dx]
					sr += float64(px[0])
					sg += float64(px[1])
					sb += float64(px[2])
				}
			}
			r, g, b := sr/4, sg/4, sb/4
			i := cy*(Width/2) + cx
			uPlane[i] = clamp8(-0.148*r - 0.291*g + 0.439*b + 128)
			vPlane[i] = clamp8(0.439*r - 0.368*g - 0.071*b + 128)
		}
	}
	return frame
}

func clamp8(v float64) byte {
	if v < 0 {
		return 0
	}
	if v > 255 {
		return 255
	}
	return byte(v + 0.5)
}

// scaleToRGB center-crops img to the 4:3 target aspect and
// bilinear-scales it to Width x Height, returning 8-bit RGB rows.
func scaleToRGB(img image.Image) [Height][Width][3]uint8 {
	var out [Height][Width][3]uint8
	bounds := img.Bounds()
	srcW, srcH := bounds.Dx(), bounds.Dy()
	// Center-crop rectangle with the target aspect (4:3).
	cropW, cropH := srcW, srcH
	if srcW*Height > srcH*Width {
		cropW = srcH * Width / Height
	} else {
		cropH = srcW * Height / Width
	}
	if cropW < 1 {
		cropW = 1
	}
	if cropH < 1 {
		cropH = 1
	}
	offX := bounds.Min.X + (srcW-cropW)/2
	offY := bounds.Min.Y + (srcH-cropH)/2
	at := func(sx, sy int) (float64, float64, float64) {
		c := color.RGBAModel.Convert(img.At(offX+sx, offY+sy)).(color.RGBA)
		return float64(c.R), float64(c.G), float64(c.B)
	}
	for y := 0; y < Height; y++ {
		fy := (float64(y)+0.5)*float64(cropH)/Height - 0.5
		y0 := int(fy)
		if y0 < 0 {
			y0, fy = 0, 0
		}
		y1 := y0 + 1
		if y1 >= cropH {
			y1 = cropH - 1
		}
		ty := fy - float64(int(fy))
		if y0 == y1 {
			ty = 0
		}
		for x := 0; x < Width; x++ {
			fx := (float64(x)+0.5)*float64(cropW)/Width - 0.5
			x0 := int(fx)
			if x0 < 0 {
				x0, fx = 0, 0
			}
			x1 := x0 + 1
			if x1 >= cropW {
				x1 = cropW - 1
			}
			tx := fx - float64(int(fx))
			if x0 == x1 {
				tx = 0
			}
			r00, g00, b00 := at(x0, y0)
			r10, g10, b10 := at(x1, y0)
			r01, g01, b01 := at(x0, y1)
			r11, g11, b11 := at(x1, y1)
			mix := func(a, b, c, d float64) uint8 {
				top := a + (b-a)*tx
				bottom := c + (d-c)*tx
				return uint8(top + (bottom-top)*ty + 0.5)
			}
			out[y][x] = [3]uint8{mix(r00, r10, r01, r11), mix(g00, g10, g01, g11), mix(b00, b10, b01, b11)}
		}
	}
	return out
}
