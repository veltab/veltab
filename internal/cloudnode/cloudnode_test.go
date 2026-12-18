package cloudnode

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

// mockControlPlane implements the cloud register/heartbeat
// protocol shapes from veltab-cloud apps/api.
type mockControlPlane struct {
	registers    atomic.Int32
	heartbeats   atomic.Int32
	lastBeat     atomic.Value // map[string]any
	lastAuth     atomic.Value // string
	lastRegister atomic.Value // map[string]any
	// Tunnel fields returned by registration, when set.
	tunnelToken    string
	tunnelHostname string
}

func (m *mockControlPlane) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/nodes:register", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		m.lastRegister.Store(body)
		if body["registrationToken"] != "vtr_test" {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		m.registers.Add(1)
		w.WriteHeader(http.StatusCreated)
		resp := map[string]any{
			"name":    "nodes/node_1",
			"nodeKey": "vtn_testkey",
		}
		if m.tunnelToken != "" {
			resp["tunnelToken"] = m.tunnelToken
		}
		if m.tunnelHostname != "" {
			resp["tunnelHostname"] = m.tunnelHostname
		}
		_ = json.NewEncoder(w).Encode(resp)
	})
	mux.HandleFunc("/v1/nodes:heartbeat", func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		m.lastBeat.Store(body)
		m.lastAuth.Store(r.Header.Get("authorization"))
		m.heartbeats.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"healthy": true})
	})
	return mux
}

func testConfig(url string) Config {
	return Config{
		APIURL:            url,
		RegistrationToken: "vtr_test",
		NodeName:          "Mac mini",
		TunnelHostname:    "node-a.example.com",
		Region:            "home",
		Capacity:          6,
	}
}

func TestRegisterPersistsKeyAndSkipsSecondTime(t *testing.T) {
	mock := &mockControlPlane{}
	server := httptest.NewServer(mock.handler())
	defer server.Close()
	dir := t.TempDir()

	client := New(testConfig(server.URL), dir, "0.2.1")
	key, err := client.EnsureRegistered(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if key != "vtn_testkey" {
		t.Fatalf("key = %q", key)
	}
	assertEngines(t, mock.lastRegister.Load().(map[string]any))
	info, err := os.Stat(filepath.Join(dir, stateFile))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("state file mode = %v, want 0600", info.Mode().Perm())
	}

	// Restart with the token gone: persisted key is reused and
	// the one-time token is not exchanged again.
	cfg := testConfig(server.URL)
	cfg.RegistrationToken = ""
	key, err = New(cfg, dir, "0.2.1").EnsureRegistered(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if key != "vtn_testkey" || mock.registers.Load() != 1 {
		t.Fatalf("key = %q registers = %d", key, mock.registers.Load())
	}
}

func TestHeartbeatReportsCapacity(t *testing.T) {
	mock := &mockControlPlane{}
	server := httptest.NewServer(mock.handler())
	defer server.Close()

	client := New(testConfig(server.URL), t.TempDir(), "0.2.1")
	client.RunningProfiles = func(context.Context) int { return 2 }
	if err := client.Heartbeat(context.Background(), "vtn_testkey"); err != nil {
		t.Fatal(err)
	}
	if mock.lastAuth.Load() != "Bearer vtn_testkey" {
		t.Fatalf("auth = %v", mock.lastAuth.Load())
	}
	beat := mock.lastBeat.Load().(map[string]any)
	if beat["runningProfiles"] != float64(2) ||
		beat["capacityProfiles"] != float64(6) ||
		beat["agentVersion"] != "0.2.1" {
		t.Fatalf("beat = %v", beat)
	}
	assertEngines(t, beat)
}

func assertEngines(t *testing.T, payload map[string]any) {
	t.Helper()
	assertEngineList(t, payload, []string{"adryfish", "clearcote", "camoucat"})
}

func assertEngineList(t *testing.T, payload map[string]any, want []string) {
	t.Helper()
	raw, ok := payload["supportedEngines"].([]any)
	if !ok {
		t.Fatalf("supportedEngines missing or not an array: %v", payload)
	}
	if len(raw) != len(want) {
		t.Fatalf("supportedEngines = %v, want %v", raw, want)
	}
	for i, w := range want {
		if raw[i] != w {
			t.Fatalf("supportedEngines = %v, want %v", raw, want)
		}
	}
}

func TestSupportedEnginesOverridePayloads(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want []string
	}{
		{name: "unset defaults to all", raw: "", want: []string{"adryfish", "clearcote", "camoucat"}},
		{name: "single adryfish", raw: "adryfish", want: []string{"adryfish"}},
		{name: "both with spaces preserves order", raw: "clearcote, adryfish", want: []string{"clearcote", "adryfish"}},
		{name: "invalid falls back to adryfish", raw: "bogus", want: []string{"adryfish"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			mock := &mockControlPlane{}
			server := httptest.NewServer(mock.handler())
			defer server.Close()
			cfg := testConfig(server.URL)
			cfg.SupportedEngines = tc.raw
			client := New(cfg, t.TempDir(), "0.2.1")
			if _, err := client.EnsureRegistered(context.Background()); err != nil {
				t.Fatal(err)
			}
			if err := client.Heartbeat(context.Background(), "vtn_testkey"); err != nil {
				t.Fatal(err)
			}
			register := mock.lastRegister.Load().(map[string]any)
			beat := mock.lastBeat.Load().(map[string]any)
			assertEngineList(t, register, tc.want)
			assertEngineList(t, beat, tc.want)
			if tc.raw == "bogus" {
				raw, _ := register["supportedEngines"].([]any)
				for _, e := range raw {
					if e == "bogus" {
						t.Fatalf("register advertised invalid engine: %v", raw)
					}
				}
			}
		})
	}
}

func TestSupportedEnginesInvalidValidation(t *testing.T) {
	for _, raw := range []string{"bogus", ",", "   ", "adryfish,bogus", "adryfish, adryfish, "} {
		cfg := testConfig("https://veltab.app/api")
		cfg.SupportedEngines = raw
		if raw == "adryfish, adryfish, " {
			if err := cfg.Validate(); err != nil {
				t.Fatalf("duplicate override %q should validate: %v", raw, err)
			}
			if err := New(cfg, t.TempDir(), "0.2.1").Validate(); err != nil {
				t.Fatalf("duplicate override %q should validate client: %v", raw, err)
			}
			continue
		}
		if err := cfg.Validate(); err == nil {
			t.Fatalf("Config.Validate should reject %q", raw)
		}
		if err := New(cfg, t.TempDir(), "0.2.1").Validate(); err == nil {
			t.Fatalf("Client.Validate should reject %q", raw)
		}
	}
}

func TestParseSupportedEngines(t *testing.T) {
	cases := []struct {
		name    string
		raw     string
		want    []string
		wantErr bool
	}{
		{name: "empty", raw: "", want: []string{"adryfish", "clearcote", "camoucat"}},
		{name: "single", raw: "adryfish", want: []string{"adryfish"}},
		{name: "trim and order", raw: " clearcote , adryfish ", want: []string{"clearcote", "adryfish"}},
		{name: "dedupe preserves order", raw: "clearcote,adryfish,clearcote", want: []string{"clearcote", "adryfish"}},
		{name: "drops empty entries", raw: "adryfish,,clearcote,", want: []string{"adryfish", "clearcote"}},
		{name: "unknown", raw: "bogus", wantErr: true},
		{name: "mixed unknown", raw: "adryfish,bogus", wantErr: true},
		{name: "comma only", raw: ",", wantErr: true},
		{name: "spaces only", raw: "   ", wantErr: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := parseSupportedEngines(tc.raw)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("parseSupportedEngines(%q) = %v, want error", tc.raw, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("parseSupportedEngines(%q): %v", tc.raw, err)
			}
			if len(got) != len(tc.want) {
				t.Fatalf("parseSupportedEngines(%q) = %v, want %v", tc.raw, got, tc.want)
			}
			for i, w := range tc.want {
				if got[i] != w {
					t.Fatalf("parseSupportedEngines(%q) = %v, want %v", tc.raw, got, tc.want)
				}
			}
		})
	}
}

func TestRunHeartbeatsUntilCancelled(t *testing.T) {
	mock := &mockControlPlane{}
	server := httptest.NewServer(mock.handler())
	defer server.Close()

	client := New(testConfig(server.URL), t.TempDir(), "0.2.1")
	client.Interval = 10 * time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	client.Run(ctx, "vtn_testkey")
	if mock.heartbeats.Load() < 3 {
		t.Fatalf("heartbeats = %d, want >= 3", mock.heartbeats.Load())
	}
}

func TestValidate(t *testing.T) {
	if err := (Config{}).Validate(); err != nil {
		t.Fatalf("disabled config should validate: %v", err)
	}
	// Zero-config: name and tunnel hostname are optional.
	cfg := Config{APIURL: "https://veltab.app/api", RegistrationToken: "vtr_x"}
	if err := cfg.Validate(); err != nil {
		t.Fatalf("zero-config registration should validate: %v", err)
	}
	cfg.NodeName, cfg.TunnelHostname = "n", "h.example.com"
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	cfg.APIURL = ""
	if err := cfg.Validate(); err == nil {
		t.Fatal("cloud mode without API URL should fail")
	}
}

func TestHeartbeat401StopsRetrying(t *testing.T) {
	var beats atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		beats.Add(1)
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":"invalid node key"}`))
	}))
	defer server.Close()
	client := New(testConfig(server.URL), t.TempDir(), "0.2.1")
	client.Interval = 10 * time.Millisecond
	done := make(chan struct{})
	go func() {
		client.Run(context.Background(), "vtn_revoked")
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("heartbeat loop did not stop after 401")
	}
	if beats.Load() != 1 {
		t.Fatalf("heartbeats = %d, want exactly 1 (no retry after 401)", beats.Load())
	}
}

func TestRegistrationConsumedTokenStopsRetrying(t *testing.T) {
	var registers atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		registers.Add(1)
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":"registration token already used"}`))
	}))
	defer server.Close()
	client := New(testConfig(server.URL), t.TempDir(), "0.2.1")
	done := make(chan struct{})
	go func() {
		client.RunWithRegistration(context.Background(), nil)
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("registration loop did not stop after token rejection")
	}
	if registers.Load() != 1 {
		t.Fatalf("registers = %d, want exactly 1 (no retry with consumed token)", registers.Load())
	}
}
