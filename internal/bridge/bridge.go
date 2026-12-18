// Package bridge is the HTTP client for the in-container
// camoucat browser bridge process (Firefox-based engine).
package bridge

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
)

// Port is the bridge HTTP port on the profile container IP.
const Port = 9333

// Client talks to one profile container's bridge.
type Client struct {
	baseURL    string
	httpClient *http.Client
}

// New returns a bridge client targeting ip:9333. The client has no
// overall timeout; callers bound requests via ctx.
func New(ip string) *Client {
	return &Client{
		baseURL:    "http://" + ip + ":" + fmt.Sprint(Port),
		httpClient: &http.Client{},
	}
}

type envelope struct {
	Error string `json:"error"`
	Value any    `json:"value"`
}

// Op invokes a bridge operation and returns its value. An error in
// the response envelope is returned verbatim regardless of HTTP
// status; no retries are attempted.
func (c *Client) Op(ctx context.Context, op string, args map[string]any) (any, error) {
	if args == nil {
		args = map[string]any{}
	}
	body, err := json.Marshal(map[string]any{"op": op, "args": args})
	if err != nil {
		return nil, fmt.Errorf("bridge op %s: %w", op, err)
	}
	return c.doEnvelope(ctx, http.MethodPost, "/op", body)
}

// Launch starts the browser in the bridge container.
func (c *Client) Launch(ctx context.Context, args map[string]any) (any, error) {
	if args == nil {
		args = map[string]any{}
	}
	body, err := json.Marshal(args)
	if err != nil {
		return nil, fmt.Errorf("bridge launch: %w", err)
	}
	return c.doEnvelope(ctx, http.MethodPost, "/launch", body)
}

// Close asks the bridge to close the browser session.
func (c *Client) Close(ctx context.Context) error {
	_, err := c.doEnvelope(ctx, http.MethodPost, "/close", []byte("{}"))
	return err
}

// Health probes the bridge; it returns the decoded JSON object.
func (c *Client) Health(ctx context.Context) (map[string]any, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/health", nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("bridge /health: HTTP %d", resp.StatusCode)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("bridge /health: decode response: %w", err)
	}
	return out, nil
}

// PutBlob uploads raw bytes under name for the bridge.
func (c *Client) PutBlob(ctx context.Context, name string, data []byte) error {
	endpoint := c.baseURL + "/blob?name=" + url.QueryEscape(name)
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, endpoint, bytes.NewReader(data))
	if err != nil {
		return err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("bridge /blob: HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(raw)))
	}
	return nil
}

func (c *Client) doEnvelope(ctx context.Context, method, path string, body []byte) (any, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("content-type", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	var env envelope
	if len(bytes.TrimSpace(raw)) > 0 {
		_ = json.Unmarshal(raw, &env)
	}
	if env.Error != "" {
		return nil, fmt.Errorf("%s", env.Error)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("bridge %s: HTTP %d", path, resp.StatusCode)
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return nil, nil
	}
	var envOut envelope
	if err := json.Unmarshal(raw, &envOut); err != nil {
		return nil, fmt.Errorf("bridge %s: decode response: %w", path, err)
	}
	return envOut.Value, nil
}
