package geo

import (
	"context"
	"testing"
)

func TestValidateProxyURI(t *testing.T) {
	ctx := context.Background()
	blocked := []string{
		"http://127.0.0.1:8080",
		"socks5://169.254.169.254:1080",
		"http://10.0.0.1:3128",
		"http://localhost:8080",
		"file:///etc/passwd",
		"ftp://8.8.8.8:21",
	}
	for _, uri := range blocked {
		if _, err := ValidateProxyURI(ctx, uri, false); err == nil {
			t.Errorf("expected %q to be rejected", uri)
		}
	}
	if _, err := ValidateProxyURI(ctx, "http://127.0.0.1:8080", true); err != nil {
		t.Errorf("expected private proxy allowed when allowPrivate=true: %v", err)
	}
	if _, err := ValidateProxyURI(ctx, "socks5://user:pass@1.1.1.1:1080", false); err != nil {
		t.Errorf("expected public proxy IP to pass: %v", err)
	}
}
