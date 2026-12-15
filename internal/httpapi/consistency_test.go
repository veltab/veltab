package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func apiRequest(t *testing.T, h http.Handler, method, target string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	req := httptest.NewRequest(method, target, &buf)
	req.Header.Set("Authorization", "Bearer vtn_cloud_node_key")
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestPatchRejectsMaskedProxyAndNormalizes(t *testing.T) {
	_, h := newTestServer(t)
	rec := apiRequest(t, h, http.MethodPatch, "/api/profiles/p1", map[string]any{
		"proxy": "socks5://***@proxy.example.com:1080",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("masked proxy: got %d %s", rec.Code, rec.Body.String())
	}
	rec = apiRequest(t, h, http.MethodPatch, "/api/profiles/p1", map[string]any{
		"name":     "renamed",
		"timezone": "america/new_york",
		"language": "en-us",
		"startUrl": "HTTPS://Example.COM/x",
		"tags":     []string{"Shop", "shop", "US"},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch: got %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Profile struct {
			Name     string   `json:"name"`
			Timezone string   `json:"timezone"`
			Language string   `json:"lang"`
			StartURL string   `json:"startUrl"`
			Tags     []string `json:"tags"`
		} `json:"profile"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	p := out.Profile
	if p.Name != "renamed" || p.Timezone != "America/New_York" ||
		p.Language != "en-US" || p.StartURL != "https://example.com/x" ||
		len(p.Tags) != 2 {
		t.Fatalf("unexpected patched profile: %+v", p)
	}
	for name, body := range map[string]map[string]any{
		"timezone": {"timezone": "Mars/Olympus"},
		"language": {"lang": "not a language!"},
		"startUrl": {"startUrl": "javascript:alert(1)"},
		"name":     {"name": "  "},
	} {
		if rec := apiRequest(t, h, http.MethodPatch, "/api/profiles/p1", body); rec.Code != http.StatusBadRequest {
			t.Errorf("patch invalid %s: got %d", name, rec.Code)
		}
	}
}

func TestPatchPlatformTriggersEnvChangedAndValidates(t *testing.T) {
	srv, h := newTestServer(t)
	fake := installFakeDocker(t, srv)
	fake.markRunning("fp-p1")

	// Invalid platform is rejected before any mutation.
	rec := apiRequest(t, h, http.MethodPatch, "/api/profiles/p1", map[string]any{
		"platform": "solaris",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("patch invalid platform: got %d %s", rec.Code, rec.Body.String())
	}
	if got := srv.Store.ProfileByIDOrName("p1").Platform; got != "" {
		t.Fatalf("platform after rejected patch = %q, want empty", got)
	}

	// A valid change is stored and, because platform is delivered
	// as container env (FINGERPRINT_PLATFORM), it must go through
	// the envChanged recreate+restart path: the running container
	// is removed and started again.
	rec = apiRequest(t, h, http.MethodPatch, "/api/profiles/p1", map[string]any{
		"platform": "macos",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("patch platform: got %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Profile struct {
			Platform string `json:"platform"`
			Running  bool   `json:"running"`
		} `json:"profile"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Profile.Platform != "macos" {
		t.Fatalf("patched platform = %q, want macos", out.Profile.Platform)
	}
	fake.mu.Lock()
	deleted := append([]string(nil), fake.deleted...)
	running := fake.running["fp-p1"]
	fake.mu.Unlock()
	foundDelete := false
	for _, name := range deleted {
		if name == "fp-p1" {
			foundDelete = true
		}
	}
	if !foundDelete {
		t.Fatalf("platform patch did not recreate the container (deleted=%v)", deleted)
	}
	if !running || !out.Profile.Running {
		t.Fatalf("profile not running after platform patch recreate (fake=%v, response=%v)", running, out.Profile.Running)
	}
}

func TestCreateProfileWithPlatform(t *testing.T) {
	srv, h := newTestServer(t)
	rec := apiRequest(t, h, http.MethodPost, "/v1/profiles", map[string]any{
		"name": "platformed", "platform": "linux", "timezone": "UTC", "lang": "en-US",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create with platform: got %d %s", rec.Code, rec.Body.String())
	}
	if got := srv.Store.ProfileByIDOrName("platformed"); got == nil || got.Platform != "linux" {
		t.Fatalf("stored platform = %+v, want linux", got)
	}
	rec = apiRequest(t, h, http.MethodPost, "/v1/profiles", map[string]any{
		"name": "bad-platform", "platform": "solaris",
	})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("create with invalid platform: got %d %s", rec.Code, rec.Body.String())
	}
}

func TestLeaseUnknownActionAndTakeoverModeValidation(t *testing.T) {
	srv, h := newTestServer(t)
	rec := apiRequest(t, h, http.MethodPost, "/api/profiles/p1/lease",
		map[string]any{"action": "explode"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("lease unknown action: got %d", rec.Code)
	}
	rec = apiRequest(t, h, http.MethodGet, "/api/profiles/p1/takeover-url?mode=sideways", nil)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("takeover invalid mode: got %d", rec.Code)
	}
	// Stopped browser: 412 PROFILE_NOT_RUNNING, parity with Cloud.
	rec = apiRequest(t, h, http.MethodGet, "/api/profiles/p1/takeover-url?mode=watch", nil)
	if rec.Code != http.StatusPreconditionFailed ||
		!strings.Contains(rec.Body.String(), "PROFILE_NOT_RUNNING") ||
		!strings.Contains(rec.Body.String(), "FAILED_PRECONDITION") {
		t.Fatalf("takeover stopped: got %d %s", rec.Code, rec.Body.String())
	}
	fake := installFakeDocker(t, srv)
	fake.markRunning("fp-p1")
	rec = apiRequest(t, h, http.MethodGet, "/api/profiles/p1/takeover-url?mode=watch", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("takeover watch: got %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "password") ||
		strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("takeover URL leaks VNC password: %s", rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "token=takeover.") {
		t.Fatalf("takeover URL missing scoped token: %s", rec.Body.String())
	}
	// wsUrl: absolute ws URL straight at websockify, same scoped
	// token as the page URL, for the embedded RFB player.
	var takeover struct {
		URL   string `json:"url"`
		WSURL string `json:"wsUrl"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &takeover); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(takeover.WSURL, "ws://") ||
		!strings.Contains(takeover.WSURL, "/takeover/p1/websockify?mode=watch&token=") {
		t.Fatalf("unexpected wsUrl: %q", takeover.WSURL)
	}
	pageToken := takeover.URL[strings.LastIndex(takeover.URL, "&token=")+len("&token="):]
	wsToken := takeover.WSURL[strings.LastIndex(takeover.WSURL, "&token=")+len("&token="):]
	if pageToken == "" || pageToken != wsToken {
		t.Fatalf("page/ws token mismatch: %q vs %q", pageToken, wsToken)
	}
}

func TestLeaseWatchHeartbeat(t *testing.T) {
	_, h := newTestServer(t)
	rec := apiRequest(t, h, http.MethodPost, "/api/profiles/p1/lease",
		map[string]any{"action": "watch"})
	if rec.Code != http.StatusOK {
		t.Fatalf("lease watch: got %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Profile struct {
			Viewers int `json:"viewers"`
		} `json:"profile"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Profile.Viewers != 1 {
		t.Fatalf("viewers after watch heartbeat = %d, want 1", out.Profile.Viewers)
	}
	// Refreshing the same watcher keeps the count at one.
	rec = apiRequest(t, h, http.MethodPost, "/api/profiles/p1/lease",
		map[string]any{"action": "watch"})
	if rec.Code != http.StatusOK {
		t.Fatalf("lease watch refresh: got %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if out.Profile.Viewers != 1 {
		t.Fatalf("viewers after watch refresh = %d, want 1", out.Profile.Viewers)
	}
}

func TestLeaseStatusAction(t *testing.T) {
	// The cloud control plane reads node lease state with
	// action "status" (its profileLease / :lease status paths).
	// It must be a no-op read that returns the full profile
	// status; rejecting it left every node takeover card stuck
	// on "unknown" with no lease expiry to count down.
	_, h := newTestServer(t)
	type leaseBody struct {
		Profile struct {
			Controller     string `json:"controller"`
			LeaseHolder    string `json:"leaseHolder"`
			LeaseExpiresAt int64  `json:"leaseExpiresAt"`
		} `json:"profile"`
	}
	read := func() leaseBody {
		rec := apiRequest(t, h, http.MethodPost, "/api/profiles/p1/lease",
			map[string]any{"action": "status"})
		if rec.Code != http.StatusOK {
			t.Fatalf("lease status: got %d %s", rec.Code, rec.Body.String())
		}
		var out leaseBody
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	idle := read()
	if idle.Profile.Controller != "idle" || idle.Profile.LeaseHolder != "" {
		t.Fatalf("idle status = %+v, want idle with no holder", idle.Profile)
	}
	rec := apiRequest(t, h, http.MethodPost, "/api/profiles/p1/lease",
		map[string]any{"action": "acquire"})
	if rec.Code != http.StatusOK {
		t.Fatalf("lease acquire: got %d %s", rec.Code, rec.Body.String())
	}
	held := read()
	if held.Profile.Controller != "human" || held.Profile.LeaseHolder == "" ||
		held.Profile.LeaseExpiresAt <= 0 {
		t.Fatalf("held status = %+v, want human holder with expiry", held.Profile)
	}
	// A status read must not disturb the lease it reports.
	again := read()
	if again.Profile.LeaseHolder != held.Profile.LeaseHolder ||
		again.Profile.LeaseExpiresAt != held.Profile.LeaseExpiresAt {
		t.Fatalf("status read mutated the lease: %+v -> %+v",
			held.Profile, again.Profile)
	}
}

func TestTakeoverWatchTokenCannotEscalate(t *testing.T) {
	srv, h := newTestServer(t)
	token := srv.Auth.MakeTakeoverToken("p1", "alice", "watch", 5*time.Minute)
	req := httptest.NewRequest(http.MethodGet,
		"/takeover/p1/websockify?mode=control&token="+token, nil)
	req.Header.Set("Upgrade", "websocket")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("watch token + mode=control: got %d %s", rec.Code, rec.Body.String())
	}
	// The same token cannot reach the REST API.
	req = httptest.NewRequest(http.MethodGet, "/api/profiles/p1?token="+token, nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("takeover token on REST API: got %d", rec.Code)
	}
}

func TestStopReportsRealError(t *testing.T) {
	// The test server's Docker socket does not exist, so stop
	// must surface the failure instead of pretending success.
	_, h := newTestServer(t)
	rec := apiRequest(t, h, http.MethodPost, "/api/profiles/p1/stop", map[string]any{})
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("stop with dead docker: got %d %s", rec.Code, rec.Body.String())
	}
}

func TestDeleteDefaultsToDeletingData(t *testing.T) {
	srv, h := newTestServer(t)
	// No body at all: profile is deleted (data deletion is the
	// default; the volume removal itself is best-effort here
	// because Docker is absent in tests).
	rec := apiRequest(t, h, http.MethodDelete, "/api/profiles/p1", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete: got %d %s", rec.Code, rec.Body.String())
	}
	if srv.Store.ProfileByIDOrName("p1") != nil {
		t.Fatal("profile still present after delete")
	}
}

func TestBatchInvalidAction(t *testing.T) {
	_, h := newTestServer(t)
	rec := apiRequest(t, h, http.MethodPost, "/api/profiles/batch",
		map[string]any{"action": "restart", "ids": []string{"p1"}})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("batch invalid action: got %d", rec.Code)
	}
	// Batch delete without ids must never mean "delete all".
	rec = apiRequest(t, h, http.MethodPost, "/api/profiles/batch",
		map[string]any{"action": "delete"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("batch delete without ids: got %d", rec.Code)
	}
}

func TestBatchDeletePerItemResults(t *testing.T) {
	srv, h := newTestServer(t)
	// Running profiles refuse, unknown ids report, order is kept.
	fake := installFakeDocker(t, srv)
	fake.markRunning("fp-p1")
	rec := apiRequest(t, h, http.MethodPost, "/v1/profiles:batch",
		map[string]any{"action": "delete", "ids": []string{"p1", "missing"}})
	if rec.Code != http.StatusOK {
		t.Fatalf("batch delete: got %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Results []struct {
			ID    string `json:"id"`
			Name  string `json:"name"`
			OK    bool   `json:"ok"`
			Error string `json:"error"`
		} `json:"results"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Results) != 2 || out.Results[0].OK ||
		!strings.Contains(out.Results[0].Error, "Stop the profile") ||
		out.Results[1].OK || out.Results[1].ID != "missing" {
		t.Fatalf("unexpected batch delete results: %+v", out.Results)
	}
	if srv.Store.ProfileByIDOrName("p1") == nil {
		t.Fatal("running profile was deleted")
	}
	// Once stopped it deletes; the missing id still just reports.
	rec = apiRequest(t, h, http.MethodPost, "/api/profiles/p1/stop", map[string]any{})
	if rec.Code != http.StatusOK {
		t.Fatalf("stop: got %d %s", rec.Code, rec.Body.String())
	}
	rec = apiRequest(t, h, http.MethodPost, "/api/profiles/batch",
		map[string]any{"action": "delete", "ids": []string{"missing", "p1"}})
	if rec.Code != http.StatusOK {
		t.Fatalf("batch delete stopped: got %d %s", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	if len(out.Results) != 2 || out.Results[0].OK || !out.Results[1].OK {
		t.Fatalf("unexpected batch delete results: %+v", out.Results)
	}
	if srv.Store.ProfileByIDOrName("p1") != nil {
		t.Fatal("stopped profile not deleted")
	}
}

func TestCreateRejectsNegativeSeed(t *testing.T) {
	_, h := newTestServer(t)
	for _, seed := range []any{-5, 2147483648, 1.5} {
		rec := apiRequest(t, h, http.MethodPost, "/v1/profiles", map[string]any{
			"name": "seeded", "seed": seed,
		})
		if rec.Code != http.StatusBadRequest {
			t.Errorf("seed %v: got %d %s", seed, rec.Code, rec.Body.String())
		}
	}
}

func TestMCPCreateDefaultsStoppedAndLanguageAlias(t *testing.T) {
	srv, _ := newTestServer(t)
	result, err := srv.mcpCall(t.Context(), "veltab_create_profile", map[string]any{
		"name": "mcp-made", "language": "ja-jp", "timezone": "asia/tokyo",
	})
	if err != nil {
		t.Fatal(err)
	}
	text := result["content"].([]map[string]any)[0]["text"].(string)
	if !strings.Contains(text, `"lang": "ja-JP"`) ||
		!strings.Contains(text, `"timezone": "Asia/Tokyo"`) ||
		!strings.Contains(text, `"running": false`) {
		t.Fatalf("unexpected MCP create result: %s", text)
	}
	if _, err := srv.mcpCall(t.Context(), "veltab_create_profile", map[string]any{
		"name": "bad-seed", "seed": float64(-1),
	}); err == nil {
		t.Fatal("MCP negative seed accepted")
	}
	if _, err := srv.mcpCall(t.Context(), "veltab_takeover_url", map[string]any{
		"id": "p1", "mode": "sideways",
	}); err == nil {
		t.Fatal("MCP invalid takeover mode accepted")
	}
	if _, err := srv.mcpCall(t.Context(), "veltab_lease", map[string]any{
		"id": "p1", "action": "explode",
	}); err == nil {
		t.Fatal("MCP unknown lease action accepted")
	}
}

func TestMCPBodyTooLargeIsExplicit(t *testing.T) {
	_, h := newTestServer(t)
	big := strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"x","arguments":{"pad":"` +
		strings.Repeat("a", maxMCPBodyBytes) + `"}}}`)
	req := httptest.NewRequest(http.MethodPost, "/mcp", big)
	req.Header.Set("Authorization", "Bearer vtn_cloud_node_key")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge ||
		!strings.Contains(rec.Body.String(), "too large") {
		t.Fatalf("oversized MCP body: got %d %s", rec.Code, rec.Body.String()[:200])
	}
}

func TestClampWaitTimeout(t *testing.T) {
	if clampWaitTimeout(-5) != 0 || clampWaitTimeout(1000) != 1000 ||
		clampWaitTimeout(10_000_000) != 60000 {
		t.Fatal("wait timeout clamp wrong")
	}
}
