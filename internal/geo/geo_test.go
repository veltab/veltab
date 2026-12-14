package geo

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestParseEdmonton(t *testing.T) {
	d := &Detector{}
	headers := http.Header{}
	headers.Set("x-client-ip", "68.148.155.7")
	headers.Set("x-client-asn", "6327")
	headers.Set("x-client-geo", "NA,CA,Alberta,Edmonton,-113.49,53.55,T5J,AB")
	result := d.parse(headers, false)
	if result.IP != "68.148.155.7" || result.Country != "CA" || result.City != "Edmonton" {
		t.Fatalf("unexpected result: %+v", result)
	}
	if result.Timezone != "America/Edmonton" {
		t.Fatalf("timezone = %q, want America/Edmonton", result.Timezone)
	}
	if result.Language != "en-CA" {
		t.Fatalf("language = %q, want en-CA", result.Language)
	}
}

func TestParseFallback(t *testing.T) {
	d := &Detector{}
	result := d.parse(http.Header{}, true)
	if result.Language == "" || !result.ViaProxy {
		t.Fatalf("unexpected fallback: %+v", result)
	}
}

func TestSocks5ConnectBounds(t *testing.T) {
	t.Run("credentials exceed 255 bytes", func(t *testing.T) {
		client, server := net.Pipe()
		defer client.Close()
		defer server.Close()
		go func() {
			buf := make([]byte, 8)
			_, _ = server.Read(buf)
			_, _ = server.Write([]byte{0x05, 0x02})
		}()
		longUser := strings.Repeat("u", 256)
		proxy := &url.URL{
			Scheme: "socks5",
			User:   url.UserPassword(longUser, "pass"),
			Host:   "127.0.0.1:1080",
		}
		err := socks5Connect(client, proxy, "example.com", "443")
		if err == nil || !strings.Contains(err.Error(), "socks5 credentials exceed 255 bytes") {
			t.Fatalf("err = %v, want credentials exceed 255 bytes", err)
		}
	})

	t.Run("host exceeds 255 bytes", func(t *testing.T) {
		client, server := net.Pipe()
		defer client.Close()
		defer server.Close()
		go func() {
			buf := make([]byte, 8)
			_, _ = server.Read(buf)
			_, _ = server.Write([]byte{0x05, 0x00})
			_, _ = io.Copy(io.Discard, server)
		}()
		proxy := &url.URL{Scheme: "socks5", Host: "127.0.0.1:1080"}
		err := socks5Connect(client, proxy, strings.Repeat("a", 256), "443")
		if err == nil || !strings.Contains(err.Error(), "socks5 host exceeds 255 bytes") {
			t.Fatalf("err = %v, want host exceeds 255 bytes", err)
		}
	})
}

func TestDetectorCacheEvictionCap(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodHead {
			t.Fatalf("method = %s, want HEAD", r.Method)
		}
		w.Header().Set("x-client-ip", "1.2.3.4")
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	d, err := NewDetector(srv.URL)
	if err != nil {
		t.Fatalf("NewDetector: %v", err)
	}
	now := time.Now()
	for i := 0; i < 256; i++ {
		d.cache[fmt.Sprintf("proxy-%d", i)] = cacheEntry{
			at:     now,
			result: Result{IP: "1.1.1.1", Language: "en-US"},
		}
	}

	res, err := d.Detect(context.Background(), "", true)
	if err != nil {
		t.Fatalf("Detect: %v", err)
	}
	if res.IP != "1.2.3.4" {
		t.Fatalf("IP = %q, want 1.2.3.4", res.IP)
	}
	if len(d.cache) != 256 {
		t.Fatalf("len(d.cache) = %d, want 256", len(d.cache))
	}
}
