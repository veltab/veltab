package httpapi

// Conformance suite: runs the shared cases in
// packages/contract/conformance/cases.json against this edition.
// Veltab Cloud runs the identical file in
// apps/api/test/conformance.test.ts. See docs/adr/0004.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"

	"github.com/veltab/veltab/internal/contract"
	"github.com/veltab/veltab/internal/dockerapi"
)

type conformanceExpect struct {
	Status       *int           `json:"status"`
	JSON         map[string]any `json:"json"`
	JSONExists   []string       `json:"jsonExists"`
	TextContains string         `json:"textContains"`
	MCPError     bool           `json:"mcpError"`
}

type conformanceStep struct {
	Kind        string             `json:"kind"`
	Method      string             `json:"method"`
	Path        json.RawMessage    `json:"path"`
	Body        map[string]any     `json:"body"`
	RawBody     string             `json:"rawBody"`
	Tool        string             `json:"tool"`
	Args        map[string]any     `json:"args"`
	Capture     map[string]any     `json:"capture"`
	Expect      conformanceExpect  `json:"expect"`
	ExpectOSS   *conformanceExpect `json:"expectOss"`
	ExpectCloud *conformanceExpect `json:"expectCloud"`
}

type conformanceCase struct {
	ID          string            `json:"id"`
	Description string            `json:"description"`
	Editions    []string          `json:"editions"`
	Steps       []conformanceStep `json:"steps"`
}

func substitute(value any, vars map[string]string) any {
	switch v := value.(type) {
	case string:
		for name, replacement := range vars {
			v = strings.ReplaceAll(v, "${"+name+"}", replacement)
		}
		return v
	case map[string]any:
		out := make(map[string]any, len(v))
		for k, item := range v {
			out[k] = substitute(item, vars)
		}
		return out
	case []any:
		out := make([]any, len(v))
		for i, item := range v {
			out[i] = substitute(item, vars)
		}
		return out
	default:
		return value
	}
}

func jsonPath(root any, path string) (any, bool) {
	current := root
	for _, part := range strings.Split(path, ".") {
		switch node := current.(type) {
		case map[string]any:
			next, ok := node[part]
			if !ok {
				return nil, false
			}
			current = next
		case []any:
			index, err := strconv.Atoi(part)
			if err != nil || index < 0 || index >= len(node) {
				return nil, false
			}
			current = node[index]
		default:
			return nil, false
		}
	}
	return current, true
}

func mergeExpect(base conformanceExpect, override *conformanceExpect) conformanceExpect {
	if override == nil {
		return base
	}
	out := base
	if override.Status != nil {
		out.Status = override.Status
	}
	if override.TextContains != "" {
		out.TextContains = override.TextContains
	}
	if override.MCPError {
		out.MCPError = true
	}
	out.JSON = map[string]any{}
	for k, v := range base.JSON {
		out.JSON[k] = v
	}
	for k, v := range override.JSON {
		out.JSON[k] = v
	}
	out.JSONExists = append(out.JSONExists, override.JSONExists...)
	return out
}

func TestConformanceCases(t *testing.T) {
	raw, err := os.ReadFile("../../packages/contract/conformance/cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var suite struct {
		Cases []conformanceCase `json:"cases"`
	}
	if err := json.Unmarshal(raw, &suite); err != nil {
		t.Fatal(err)
	}
	srv, handler := newTestServer(t)
	// Shared cases may start a profile (takeover-default-watch);
	// serve a fake Docker daemon so lifecycle steps run without a
	// real daemon, mirroring Cloud's mocked placement.
	installFakeDocker(t, srv)
	vars := map[string]string{}

	do := func(method, path string, body []byte) (int, any, string) {
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		req.Header.Set("Authorization", "Bearer vtn_cloud_node_key")
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		var decoded any
		_ = json.Unmarshal(rec.Body.Bytes(), &decoded)
		return rec.Code, decoded, rec.Body.String()
	}

	for _, tc := range suite.Cases {
		if len(tc.Editions) > 0 {
			applies := false
			for _, edition := range tc.Editions {
				if edition == "oss" {
					applies = true
				}
			}
			if !applies {
				continue
			}
		}
		t.Run(tc.ID, func(t *testing.T) {
			for i, step := range tc.Steps {
				expect := mergeExpect(step.Expect, step.ExpectOSS)
				var status int
				var decoded any
				var text string
				mcpError := false
				switch step.Kind {
				case "http":
					path := ""
					var plain string
					if err := json.Unmarshal(step.Path, &plain); err == nil {
						path = plain
					} else {
						var perEdition map[string]string
						if err := json.Unmarshal(step.Path, &perEdition); err != nil {
							t.Fatalf("step %d: bad path", i)
						}
						path = perEdition["oss"]
					}
					path = substitute(path, vars).(string)
					var body []byte
					if step.RawBody != "" {
						body = []byte(step.RawBody)
					} else if step.Body != nil {
						body, _ = json.Marshal(substitute(step.Body, vars))
					}
					status, decoded, text = do(step.Method, path, body)
				case "mcp":
					payload, _ := json.Marshal(map[string]any{
						"jsonrpc": "2.0", "id": 1, "method": "tools/call",
						"params": map[string]any{
							"name":      step.Tool,
							"arguments": substitute(step.Args, vars),
						},
					})
					status, decoded, text = do(http.MethodPost, "/mcp", payload)
					if result, ok := jsonPath(decoded, "result"); ok {
						if resultMap, ok := result.(map[string]any); ok {
							mcpError, _ = resultMap["isError"].(bool)
							if content, ok := resultMap["content"].([]any); ok && len(content) > 0 {
								if first, ok := content[0].(map[string]any); ok {
									text, _ = first["text"].(string)
								}
							}
						}
					}
					if _, hasError := jsonPath(decoded, "error"); hasError {
						mcpError = true
					}
				default:
					t.Fatalf("step %d: unknown kind %q", i, step.Kind)
				}

				if expect.Status != nil && status != *expect.Status {
					t.Errorf("step %d: status = %d, want %d (body %s)", i, status, *expect.Status, text)
				}
				if expect.MCPError != mcpError {
					t.Errorf("step %d: mcpError = %v, want %v (body %s)", i, mcpError, expect.MCPError, text)
				}
				if expect.TextContains != "" && !strings.Contains(text, expect.TextContains) {
					t.Errorf("step %d: text %q does not contain %q", i, text, expect.TextContains)
				}
				for path, want := range expect.JSON {
					got, ok := jsonPath(decoded, path)
					if !ok || !reflect.DeepEqual(got, want) {
						t.Errorf("step %d: json %s = %v (present %v), want %v", i, path, got, ok, want)
					}
				}
				for _, path := range expect.JSONExists {
					if _, ok := jsonPath(decoded, path); !ok {
						t.Errorf("step %d: json %s missing", i, path)
					}
				}
				for name, capture := range step.Capture {
					path := ""
					switch c := capture.(type) {
					case string:
						path = c
					case map[string]any:
						path, _ = c["oss"].(string)
					}
					value, ok := jsonPath(decoded, path)
					if !ok {
						t.Fatalf("step %d: capture %s at %s missing", i, name, path)
					}
					vars[name] = fmt.Sprint(value)
				}
			}
		})
	}
}

// The MCP tools/list surface must be exactly the contract table.
func TestConformanceMCPToolsList(t *testing.T) {
	_, handler := newTestServer(t)
	req := httptest.NewRequest(http.MethodPost, "/mcp",
		strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	req.Header.Set("Authorization", "Bearer vtn_cloud_node_key")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var body struct {
		Result struct {
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if len(body.Result.Tools) != len(contract.MCPTools) {
		t.Fatalf("tools/list = %d tools, contract has %d",
			len(body.Result.Tools), len(contract.MCPTools))
	}
	for i, tool := range body.Result.Tools {
		if tool.Name != contract.MCPTools[i].Name {
			t.Errorf("tool %d = %s, contract %s", i, tool.Name, contract.MCPTools[i].Name)
		}
	}
}

// fakeDocker is an in-memory Docker Engine API subset (inspect,
// create, start, stop, remove, image inspect) on a unix socket,
// enough for profile lifecycle in tests.
type fakeDocker struct {
	mu      sync.Mutex
	running map[string]bool
	deleted []string
}

func installFakeDocker(t *testing.T, srv *Server) *fakeDocker {
	t.Helper()
	fake := &fakeDocker{running: map[string]bool{}}
	sock := filepath.Join(t.TempDir(), "docker.sock")
	listener, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(fake.serve)}
	go func() { _ = server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close() })
	client := dockerapi.New(sock)
	srv.Docker = client
	srv.Profiles.Docker = client
	return fake
}

// markRunning pretends a container exists and is running.
func (f *fakeDocker) markRunning(name string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.running[name] = true
}

func (f *fakeDocker) serve(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	// Strip the /v1.44 version prefix.
	if len(parts) > 0 && strings.HasPrefix(parts[0], "v1.") {
		parts = parts[1:]
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case len(parts) >= 2 && parts[0] == "images" && r.Method == http.MethodGet:
		writeJSON(w, http.StatusOK, map[string]any{"Id": "sha256:fake"})
	case len(parts) == 2 && parts[0] == "containers" && parts[1] == "create":
		name := r.URL.Query().Get("name")
		if _, ok := f.running[name]; !ok {
			f.running[name] = false
		}
		writeJSON(w, http.StatusCreated, map[string]any{"Id": name})
	case len(parts) == 3 && parts[0] == "containers" && parts[2] == "json":
		running, ok := f.running[parts[1]]
		if !ok {
			writeJSON(w, http.StatusNotFound, map[string]any{"message": "no such container"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"Image": "sha256:fake",
			"State": map[string]any{"Running": running},
			"NetworkSettings": map[string]any{
				"Networks": map[string]any{},
			},
		})
	case len(parts) == 3 && parts[0] == "containers" && parts[2] == "start":
		if _, ok := f.running[parts[1]]; !ok {
			writeJSON(w, http.StatusNotFound, map[string]any{"message": "no such container"})
			return
		}
		f.running[parts[1]] = true
		w.WriteHeader(http.StatusNoContent)
	case len(parts) == 3 && parts[0] == "containers" && parts[2] == "stop":
		if _, ok := f.running[parts[1]]; ok {
			f.running[parts[1]] = false
		}
		w.WriteHeader(http.StatusNoContent)
	case len(parts) == 2 && parts[0] == "containers" && r.Method == http.MethodDelete:
		delete(f.running, parts[1])
		f.deleted = append(f.deleted, parts[1])
		w.WriteHeader(http.StatusNoContent)
	case len(parts) == 2 && parts[0] == "volumes" && r.Method == http.MethodDelete:
		w.WriteHeader(http.StatusNoContent)
	default:
		writeJSON(w, http.StatusNotFound, map[string]any{"message": "fake docker: unhandled " + r.URL.Path})
	}
}
