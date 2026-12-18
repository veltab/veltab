package bridge

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOpReturnsValue(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/op" {
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
		}
		var req struct {
			Op   string         `json:"op"`
			Args map[string]any `json:"args"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("decode request: %v", err)
		}
		if req.Op != "eval" || req.Args["x"] != float64(1) {
			t.Errorf("request = %+v", req)
		}
		_, _ = w.Write([]byte(`{"value":{"ok":true}}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	val, err := c.Op(context.Background(), "eval", map[string]any{"x": 1})
	if err != nil {
		t.Fatal(err)
	}
	m, ok := val.(map[string]any)
	if !ok || m["ok"] != true {
		t.Fatalf("value = %#v", val)
	}
}

func TestOpNilArgsSendsEmptyObject(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("decode request: %v", err)
			return
		}
		args, ok := req["args"].(map[string]any)
		if !ok || len(args) != 0 {
			t.Errorf("args = %#v, want empty object", req["args"])
		}
		_, _ = w.Write([]byte(`{"value":null}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	if _, err := c.Op(context.Background(), "status", nil); err != nil {
		t.Fatal(err)
	}
}

func TestOpErrorBodyWith502(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"error":"bridge crashed"}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	_, err := c.Op(context.Background(), "eval", nil)
	if err == nil || !strings.Contains(err.Error(), "bridge crashed") {
		t.Fatalf("err = %v, want message verbatim", err)
	}
}

func TestOpConflictError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":"profile not running"}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	_, err := c.Op(context.Background(), "eval", nil)
	if err == nil || err.Error() != "profile not running" {
		t.Fatalf("err = %v, want profile not running", err)
	}
}

func TestOpNon2xxWithoutErrorBody(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	_, err := c.Op(context.Background(), "eval", nil)
	if err == nil || !strings.Contains(err.Error(), "500") {
		t.Fatalf("err = %v, want status mention", err)
	}
}

func TestLaunchEnvelope(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != "/launch" {
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"value":"started"}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	val, err := c.Launch(context.Background(), map[string]any{"headless": true})
	if err != nil || val != "started" {
		t.Fatalf("val = %#v err = %v", val, err)
	}
}

func TestClose(t *testing.T) {
	var called bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		if r.Method != http.MethodPost || r.URL.Path != "/close" {
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
		}
		raw, _ := io.ReadAll(r.Body)
		if string(raw) != "{}" {
			t.Errorf("body = %q, want {}", raw)
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	if err := c.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !called {
		t.Fatal("close not called")
	}
}

func TestCloseErrorEnvelope(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"error":"not running"}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	err := c.Close(context.Background())
	if err == nil || err.Error() != "not running" {
		t.Fatalf("err = %v, want not running", err)
	}
}

func TestHealthOKAndFail(t *testing.T) {
	okServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/health" {
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"ok":true,"browserVersion":"Firefox/1"}`))
	}))
	defer okServer.Close()
	c := &Client{baseURL: okServer.URL, httpClient: http.DefaultClient}
	health, err := c.Health(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if health["browserVersion"] != "Firefox/1" {
		t.Fatalf("health = %v", health)
	}

	failServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer failServer.Close()
	c = &Client{baseURL: failServer.URL, httpClient: http.DefaultClient}
	if _, err := c.Health(context.Background()); err == nil {
		t.Fatal("expected health error")
	}
}

func TestPutBlobPathQueryBody(t *testing.T) {
	var gotPath, gotQuery, gotBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.Query().Get("name")
		raw, _ := io.ReadAll(r.Body)
		gotBody = string(raw)
		if r.Method != http.MethodPut {
			t.Errorf("method = %s", r.Method)
		}
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	if err := c.PutBlob(context.Background(), "a b/c.bin", []byte{1, 2, 3}); err != nil {
		t.Fatal(err)
	}
	if gotPath != "/blob" || gotQuery != "a b/c.bin" || gotBody != "\x01\x02\x03" {
		t.Fatalf("path=%q query=%q body=%q", gotPath, gotQuery, gotBody)
	}
}

func TestPutBlobNon2xx(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"bad blob"}`))
	}))
	defer srv.Close()
	c := &Client{baseURL: srv.URL, httpClient: http.DefaultClient}
	if err := c.PutBlob(context.Background(), "x", nil); err == nil {
		t.Fatal("expected error")
	}
}
