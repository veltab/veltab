package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"
)

func TestSessionAndPassword(t *testing.T) {
	s := NewService("admin-password-123", "api-key")
	token := s.MakeSession("admin")
	user, ok := s.ParseSession(token)
	if !ok || user != "admin" {
		t.Fatalf("session roundtrip failed: %q %v", user, ok)
	}
	if _, ok := s.ParseSession(token + "x"); ok {
		t.Fatal("tampered session accepted")
	}
	hash, err := HashPassword("correct horse battery")
	if err != nil {
		t.Fatal(err)
	}
	if !VerifyPassword("correct horse battery", hash) {
		t.Fatal("password verify failed")
	}
	if VerifyPassword("wrong", hash) {
		t.Fatal("wrong password accepted")
	}
	bound := s.MakeSessionForUser("alice", hash)
	u, ver, ok := s.ParseSessionWithVersion(bound)
	if !ok || u != "alice" || ver != PasswordFingerprint(hash) {
		t.Fatalf("bound session mismatch: %q %q %v", u, ver, ok)
	}
}

func TestScopedCDPToken(t *testing.T) {
	s := NewService("admin-password-123", "api-key")
	tok := s.MakeCDPToken("prof-1", "alice", 5*time.Minute)
	id, ok := s.ParseCDPToken(tok, "prof-1")
	if !ok || id.Username != "alice" || id.Role != "operator" || !id.CanAccess("prof-1") || id.CanAccess("prof-2") {
		t.Fatalf("unexpected cdp identity: %+v %v", id, ok)
	}
	if _, ok := s.ParseCDPToken(tok, "prof-2"); ok {
		t.Fatal("cdp token accepted for wrong profile")
	}
}

func TestCloudIdentityHMAC(t *testing.T) {
	s := NewService("admin-password-123", "local-api-key")
	nodeKey := "vtn_test_secret_key"
	s.SetCloudNodeKey(nodeKey)

	body := []byte(`{"action":"acquire"}`)
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	path := "/api/profiles/abc/lease"
	mac := hmac.New(sha256.New, []byte(nodeKey))
	mac.Write([]byte("POST\n" + path + "\n" + ts + "\n"))
	mac.Write(body)
	sig := hex.EncodeToString(mac.Sum(nil))

	req := httptest.NewRequest(http.MethodPost, path, nil)
	req.Header.Set("Authorization", "Bearer "+nodeKey)
	req.Header.Set("X-Veltab-Timestamp", ts)
	req.Header.Set("X-Veltab-Signature", sig)
	req.Header.Set("X-Veltab-Actor", "user:u_123")

	id, ok := s.CloudIdentity(req, body)
	if !ok || id.Username != "user:u_123" || id.Role != "admin" {
		t.Fatalf("expected valid cloud identity, got %+v %v", id, ok)
	}

	// Tampered body must fail.
	if _, ok := s.CloudIdentity(req, []byte(`{"action":"release"}`)); ok {
		t.Fatal("tampered body accepted")
	}
	// Expired timestamp must fail.
	oldTS := strconv.FormatInt(time.Now().Add(-10*time.Minute).Unix(), 10)
	req.Header.Set("X-Veltab-Timestamp", oldTS)
	if _, ok := s.CloudIdentity(req, body); ok {
		t.Fatal("expired timestamp accepted")
	}
}

func TestTakeoverTokenScoped(t *testing.T) {
	s := NewService("admin-password-123", "api-key")
	watch := s.MakeTakeoverToken("prof-1", "alice", "watch", 5*time.Minute)
	id, ok := s.ParseTakeoverToken(watch, "prof-1")
	if !ok || id.TakeoverMode != "watch" || id.Role != "viewer" || id.CanOperate() {
		t.Fatalf("watch identity: %+v %v", id, ok)
	}
	if _, ok := s.ParseTakeoverToken(watch, "prof-2"); ok {
		t.Fatal("takeover token accepted for wrong profile")
	}
	control := s.MakeTakeoverToken("prof-1", "alice", "control", 5*time.Minute)
	id, ok = s.ParseTakeoverToken(control, "prof-1")
	if !ok || id.TakeoverMode != "control" || !id.CanOperate() {
		t.Fatalf("control identity: %+v %v", id, ok)
	}
	// A CDP token is not a takeover token and vice versa.
	cdp := s.MakeCDPToken("prof-1", "alice", 5*time.Minute)
	if _, ok := s.ParseTakeoverToken(cdp, "prof-1"); ok {
		t.Fatal("cdp token accepted as takeover token")
	}
	if _, ok := s.ParseCDPToken(watch, "prof-1"); ok {
		t.Fatal("takeover token accepted as cdp token")
	}
}

func TestCloudNodeKeyBecomesAPIKey(t *testing.T) {
	s := NewService("admin-password-123", "local-api-key")
	s.SetCloudNodeKey("vtn_node_key")
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.Header.Set("Authorization", "Bearer vtn_node_key")
	if _, ok := s.APIKeyIdentity(req); !ok {
		t.Fatal("node key not accepted as API key")
	}
	req.Header.Set("Authorization", "Bearer local-api-key")
	if _, ok := s.APIKeyIdentity(req); ok {
		t.Fatal("old API key still accepted after node key set")
	}
}

func TestKasmWatchPasswordDerivation(t *testing.T) {
	// Cross-checked against the browser entrypoint's python
	// derivation: sha256("veltab-watch-v1:"+control) hex[:32].
	got := KasmWatchPassword("test-control-password")
	if len(got) != 32 {
		t.Fatalf("len = %d, want 32", len(got))
	}
	if got == "test-control-password" || got == KasmWatchPassword("other") {
		t.Fatal("watch password must differ per control password")
	}
	if got != KasmWatchPassword("test-control-password") {
		t.Fatal("derivation must be deterministic")
	}
}
