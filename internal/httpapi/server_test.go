package httpapi

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ExporAI/veltab/internal/audit"
	"github.com/ExporAI/veltab/internal/auth"
	"github.com/ExporAI/veltab/internal/config"
	"github.com/ExporAI/veltab/internal/lease"
	"github.com/ExporAI/veltab/internal/store"
)

func testServer(t *testing.T) http.Handler {
	t.Helper()
	dir := t.TempDir()
	st, err := store.Open(dir)
	if err != nil {
		t.Fatal(err)
	}
	hash, err := auth.HashPassword("viewer-password")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.SaveUsers([]*store.User{
		{Username: "viewer1", PasswordHash: hash, Role: "viewer", Profiles: []string{"p1"}},
	}); err != nil {
		t.Fatal(err)
	}
	server := &Server{
		Cfg:   config.Config{AdminPassword: "admin-password-123", APIKey: "test-api-key"},
		Store: st,
		Lease: lease.NewManager(),
		Auth:  auth.NewService("admin-password-123", "test-api-key"),
		Audit: audit.Open(dir),
	}
	return server.Handler()
}

func TestUnauthenticatedRejected(t *testing.T) {
	handler := testServer(t)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest("GET", "/api/me", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}

func TestAPIKeyIdentity(t *testing.T) {
	handler := testServer(t)
	req := httptest.NewRequest("GET", "/api/me", nil)
	req.Header.Set("Authorization", "Bearer test-api-key")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
}

func TestViewerCannotManageUsersOrMCP(t *testing.T) {
	handler := testServer(t)
	login := httptest.NewRecorder()
	handler.ServeHTTP(login, httptest.NewRequest("POST", "/api/login",
		strings.NewReader(`{"username":"viewer1","password":"viewer-password"}`)))
	if login.Code != http.StatusOK {
		t.Fatalf("login status = %d", login.Code)
	}
	cookie := login.Result().Cookies()[0]
	for _, path := range []string{"/api/users", "/api/audit"} {
		req := httptest.NewRequest("GET", path, nil)
		req.AddCookie(cookie)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("%s status = %d, want 403", path, rec.Code)
		}
	}
	req := httptest.NewRequest("POST", "/mcp", strings.NewReader(`{}`))
	req.AddCookie(cookie)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("/mcp status = %d, want 403", rec.Code)
	}
}

func TestWrongPasswordRejected(t *testing.T) {
	handler := testServer(t)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest("POST", "/api/login",
		strings.NewReader(`{"username":"admin","password":"wrong"}`)))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}
