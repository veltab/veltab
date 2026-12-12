package profile

import (
	"bytes"
	"testing"

	"github.com/ExporAI/veltab/internal/store"
)

func TestPublicMasksSecrets(t *testing.T) {
	p := &store.Profile{
		Name:        "shop",
		Proxy:       "socks5://user:secret@proxy.example.com:1080",
		VNCPassword: "vnc-secret",
	}
	public := Public(p)
	if public.VNCPassword != "" {
		t.Fatal("VNC password leaked")
	}
	if public.Proxy != "socks5://***@proxy.example.com:1080" {
		t.Fatalf("proxy = %q", public.Proxy)
	}
	if p.Proxy != "socks5://user:secret@proxy.example.com:1080" {
		t.Fatal("original profile mutated")
	}
}

func TestPublicDirectProxyUnchanged(t *testing.T) {
	public := Public(&store.Profile{Proxy: "socks5://proxy.example.com:1080"})
	if public.Proxy != "socks5://proxy.example.com:1080" {
		t.Fatalf("proxy = %q", public.Proxy)
	}
}

func TestSanitizeLabel(t *testing.T) {
	cases := map[string]string{
		"":             "manual",
		"before login": "before-login",
		"a/b\\c:d":     "a-b-c-d",
		"keep-This_1":  "keep-This_1",
	}
	for in, want := range cases {
		if got := sanitizeLabel(in); got != want {
			t.Errorf("sanitizeLabel(%q) = %q, want %q", in, got, want)
		}
	}
	long := sanitizeLabel("abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz")
	if len(long) != 40 {
		t.Errorf("long label len = %d, want 40", len(long))
	}
}

func TestBackupEncryptRoundTrip(t *testing.T) {
	plain := []byte("fake tar contents with login state")
	encrypted, err := encryptBackup(plain, "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(encrypted, plain) {
		t.Fatal("plaintext visible in encrypted backup")
	}
	decrypted, err := DecryptBackup(encrypted, "correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(decrypted, plain) {
		t.Fatal("round trip mismatch")
	}
	if _, err := DecryptBackup(encrypted, "wrong password"); err == nil {
		t.Fatal("wrong password accepted")
	}
}
