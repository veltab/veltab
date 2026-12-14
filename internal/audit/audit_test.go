package audit

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRecordAndRecentOrder(t *testing.T) {
	dir := t.TempDir()
	log := Open(dir)

	log.Record("alice", "first", map[string]any{"seq": 1})
	log.Record("bob", "second", map[string]any{"seq": 2})
	log.Record("carol", "third", map[string]any{"seq": 3})

	entries := log.Recent(2)
	if len(entries) != 2 {
		t.Fatalf("expected 2 entries, got %d", len(entries))
	}
	if entries[0]["action"] != "third" || entries[1]["action"] != "second" {
		t.Fatalf("unexpected order: %+v", entries)
	}
	if got := log.Recent(0); got != nil {
		t.Fatalf("expected nil for n<=0, got %+v", got)
	}
}

func TestRecentTailSeekLargeFile(t *testing.T) {
	dir := t.TempDir()
	log := Open(dir)

	// Write > 64 KiB so Recent must read multiple 32 KiB chunks from the tail.
	pad := strings.Repeat("x", 512)
	const total = 180
	for i := 0; i < total; i++ {
		log.Record("bot", fmt.Sprintf("evt-%03d", i), map[string]any{"pad": pad})
	}

	entries := log.Recent(5)
	if len(entries) != 5 {
		t.Fatalf("expected 5 entries, got %d", len(entries))
	}
	for i := 0; i < 5; i++ {
		want := fmt.Sprintf("evt-%03d", total-1-i)
		if entries[i]["action"] != want {
			t.Fatalf("entry[%d] = %v, want %s", i, entries[i]["action"], want)
		}
	}
}

func TestRotationAtThreshold(t *testing.T) {
	dir := t.TempDir()
	log := Open(dir)
	logPath := filepath.Join(dir, "audit.log")

	// Pre-populate a file at the rotation threshold.
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(maxAuditLogBytes); err != nil {
		_ = f.Close()
		t.Fatal(err)
	}
	_ = f.Close()

	log.Record("admin", "post_rotate", nil)

	if _, err := os.Stat(logPath + ".1"); err != nil {
		t.Fatalf("expected rotated file audit.log.1: %v", err)
	}
	entries := log.Recent(5)
	if len(entries) != 1 || entries[0]["action"] != "post_rotate" {
		t.Fatalf("expected single post_rotate entry in new log, got %+v", entries)
	}
}
