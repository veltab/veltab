package httpapi

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/auth"
	"github.com/veltab/veltab/internal/config"
	"github.com/veltab/veltab/internal/dockerapi"
	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/lease"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

func newTestServer(t *testing.T) (*Server, http.Handler) {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddProfile(&store.Profile{
		ID: "p1", Name: "alpha", Seed: 42, Timezone: "UTC", Language: "en-US", VNCPassword: "secret",
	}); err != nil {
		t.Fatal(err)
	}
	viewerHash, _ := auth.HashPassword("viewer-pass-123")
	_ = st.SaveUsers([]*store.User{{
		Username: "viewer1", Role: "viewer", PasswordHash: viewerHash, Profiles: []string{"*"},
	}})
	cfg := config.Config{
		AdminPassword: "admin-password-123",
		APIKey:        "vtn_cloud_node_key",
		DataDir:       dir,
	}
	authSvc := auth.NewService(cfg.AdminPassword, cfg.APIKey)
	authSvc.SetCloudNodeKey("vtn_cloud_node_key")
	detector, _ := geo.NewDetector("https://example.invalid")
	leases := lease.NewManager()
	auditLog := audit.Open(dir)
	docker := dockerapi.New(dir + "/nonexistent.sock")
	profiles := &profile.Service{Cfg: cfg, Store: st, Docker: docker, Geo: detector, Lease: leases, Audit: auditLog}
	srv := &Server{
		Cfg: cfg, Store: st, Profiles: profiles, Docker: docker, Geo: detector,
		Lease: leases, Auth: authSvc, Audit: auditLog,
	}
	return srv, srv.Handler()
}

func TestExtensionDeleteBlocksPathTraversal(t *testing.T) {
	_, h := newTestServer(t)
	req := httptest.NewRequest(http.MethodDelete, "/api/profiles/p1/extensions/%2e%2e", nil)
	req.Header.Set("Authorization", "Bearer vtn_cloud_node_key")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for path traversal, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestViewerCannotProbeGeo(t *testing.T) {
	srv, h := newTestServer(t)
	user := srv.Store.UserByName("viewer1")
	req := httptest.NewRequest(http.MethodGet, "/api/geo?proxy=http://127.0.0.1:8080", nil)
	req.AddCookie(&http.Cookie{Name: "fp_session", Value: srv.Auth.MakeSessionForUser("viewer1", user.PasswordHash)})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for viewer /api/geo, got %d", rec.Code)
	}
}

func TestSensitiveHeadersStripped(t *testing.T) {
	for _, h := range []string{"Cookie", "Authorization", "Proxy-Authorization", "X-Veltab-Signature", "X-Veltab-Node"} {
		if !isSensitiveHeader(h) {
			t.Errorf("expected %s to be stripped", h)
		}
	}
	if isSensitiveHeader("Sec-WebSocket-Key") {
		t.Errorf("Sec-WebSocket-Key should not be stripped")
	}
}

func TestMCPLeaseCannotForceReleaseHuman(t *testing.T) {
	srv, _ := newTestServer(t)
	srv.Lease.Acquire("p1", "alice")
	_, err := srv.mcpCall(t.Context(), "veltab_lease", map[string]any{
		"id": "p1", "action": "release",
	})
	if err == nil || !strings.Contains(err.Error(), "cannot force-release human") {
		t.Fatalf("expected error blocking MCP force-release, got: %v", err)
	}
	if holder := srv.Lease.HumanLease("p1"); holder != "alice" {
		t.Fatalf("human lease was dropped: %q", holder)
	}
	if _, err := srv.mcpCall(t.Context(), "veltab_screenshot", map[string]any{"id": "p1"}); err == nil {
		t.Fatal("expected veltab_screenshot to be rejected while human holds lease")
	}
}

func TestCloudSignedLeaseConflictBetweenActors(t *testing.T) {
	_, h := newTestServer(t)
	signReq := func(actor string, body []byte) *http.Request {
		path := "/api/profiles/p1/lease"
		ts := strconv.FormatInt(time.Now().Unix(), 10)
		mac := hmac.New(sha256.New, []byte("vtn_cloud_node_key"))
		mac.Write([]byte("POST\n" + path + "\n" + ts + "\n"))
		mac.Write(body)
		req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer vtn_cloud_node_key")
		req.Header.Set("X-Veltab-Timestamp", ts)
		req.Header.Set("X-Veltab-Signature", hex.EncodeToString(mac.Sum(nil)))
		req.Header.Set("X-Veltab-Actor", actor)
		return req
	}
	acquireBody, _ := json.Marshal(map[string]any{"action": "acquire"})
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, signReq("user:alice", acquireBody))
	if rec1.Code != http.StatusOK {
		t.Fatalf("alice acquire failed: %d %s", rec1.Code, rec1.Body.String())
	}
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, signReq("user:bob", acquireBody))
	if rec2.Code != http.StatusConflict {
		t.Fatalf("expected 409 for bob while alice holds lease, got %d", rec2.Code)
	}
}

func TestDataTarAdminOnly(t *testing.T) {
	srv, h := newTestServer(t)
	user := srv.Store.UserByName("viewer1")
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		req := httptest.NewRequest(method, "/api/profiles/p1/data-tar", strings.NewReader("tar"))
		req.AddCookie(&http.Cookie{Name: "fp_session", Value: srv.Auth.MakeSessionForUser("viewer1", user.PasswordHash)})
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for viewer %s data-tar, got %d", method, rec.Code)
		}
	}
	// Admin passes the role gate (fails later on Docker, not 403).
	req := httptest.NewRequest(http.MethodPut, "/api/profiles/p1/data-tar", strings.NewReader(""))
	req.Header.Set("Authorization", "Bearer vtn_cloud_node_key")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 empty tar for admin, got %d: %s", rec.Code, rec.Body.String())
	}
}
