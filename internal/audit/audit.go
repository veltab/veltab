// Package audit writes append-only JSON-lines audit entries.
package audit

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const maxAuditLogBytes = 10 << 20 // 10 MiB rotation threshold

// Log is an append-only audit log file.
type Log struct {
	mu   sync.Mutex
	path string
}

// Open creates the audit log in dir.
func Open(dir string) *Log {
	return &Log{path: filepath.Join(dir, "audit.log")}
}

// Record appends one entry. Failures are swallowed: auditing must
// never break the operation it describes.
func (l *Log) Record(actor, action string, detail map[string]any) {
	entry := map[string]any{
		"at":     time.Now().UTC().Format(time.RFC3339),
		"actor":  actor,
		"action": action,
	}
	for k, v := range detail {
		entry[k] = v
	}
	data, err := json.Marshal(entry)
	if err != nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if info, err := os.Stat(l.path); err == nil && info.Size() >= maxAuditLogBytes {
		_ = os.Rename(l.path, l.path+".1")
	}
	f, err := os.OpenFile(l.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(data, '\n'))
}

// Recent returns the last n entries, newest first, reading from the tail of the log.
func (l *Log) Recent(n int) []map[string]any {
	if n <= 0 {
		return nil
	}
	l.mu.Lock()
	f, err := os.Open(l.path)
	if err != nil {
		l.mu.Unlock()
		return nil
	}
	info, err := f.Stat()
	if err != nil {
		_ = f.Close()
		l.mu.Unlock()
		return nil
	}
	size := info.Size()
	if size == 0 {
		_ = f.Close()
		l.mu.Unlock()
		return nil
	}

	const chunkSize = int64(32 * 1024)
	var tail []byte
	offset := size
	newlineCount := 0
	for offset > 0 && newlineCount <= n {
		readSize := chunkSize
		if offset < readSize {
			readSize = offset
		}
		offset -= readSize
		buf := make([]byte, readSize)
		if _, err := f.ReadAt(buf, offset); err != nil && err != io.EOF {
			break
		}
		newlineCount += bytes.Count(buf, []byte{'\n'})
		tail = append(buf, tail...)
	}
	_ = f.Close()
	l.mu.Unlock()

	rawLines := bytes.Split(tail, []byte{'\n'})
	// If we didn't reach the start of the file, rawLines[0] may be a partial line.
	if offset > 0 && len(rawLines) > 0 {
		rawLines = rawLines[1:]
	}
	lines := make([]map[string]any, 0, min(n, len(rawLines)))
	for i := len(rawLines) - 1; i >= 0 && len(lines) < n; i-- {
		line := bytes.TrimSpace(rawLines[i])
		if len(line) == 0 {
			continue
		}
		var entry map[string]any
		if json.Unmarshal(line, &entry) == nil {
			lines = append(lines, entry)
		}
	}
	return lines
}
