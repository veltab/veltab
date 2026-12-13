// Package cloudnode connects the agent to Veltab Cloud as a
// self-hosted/BYO node: it exchanges a one-time registration
// token for the long-lived node key, persists the key in the
// data directory, and heartbeats capacity every 30 seconds
// (the control plane marks nodes offline after 90 seconds).
//
// The node key doubles as the agent API_KEY: the control plane
// forwards commands to the tunnel hostname with it, so cloud
// mode owns the API key. Secrets are never logged.
package cloudnode

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Config is the cloud-mode configuration from the environment.
type Config struct {
	// APIURL is the control-plane base, e.g. https://veltab.app/api.
	APIURL string
	// RegistrationToken is the one-time vtr_ token; only needed
	// until the node key is persisted.
	RegistrationToken string
	// NodeKey is a previously exchanged vtn_ key, if provided
	// directly instead of via the state file.
	NodeKey        string
	NodeName       string
	TunnelHostname string
	Region         string
	Capacity       int
	ChromeVersion  string
}

// Enabled reports whether cloud mode is configured at all.
func (c Config) Enabled() bool {
	return c.RegistrationToken != "" || c.NodeKey != ""
}

// Validate checks the fields registration needs.
func (c Config) Validate() error {
	if !c.Enabled() {
		return nil
	}
	if c.APIURL == "" {
		return errors.New("CLOUD_API_URL must be set in cloud mode")
	}
	if c.NodeKey == "" && c.RegistrationToken != "" {
		if c.NodeName == "" {
			return errors.New("CLOUD_NODE_NAME is required to register")
		}
		if c.TunnelHostname == "" {
			return errors.New("CLOUD_TUNNEL_HOSTNAME is required to register")
		}
	}
	return nil
}

// State is the persisted registration result (0600 in data dir).
type State struct {
	NodeID  string `json:"nodeId"`
	NodeKey string `json:"nodeKey"`
}

const stateFile = "cloud-node.json"

// Client talks to the control plane node endpoints.
type Client struct {
	cfg     Config
	dataDir string
	http    *http.Client
	version string
	// RunningProfiles reports the live running count for
	// heartbeats; nil reports 0.
	RunningProfiles func(ctx context.Context) int
	// Interval between heartbeats; zero means 30s.
	Interval time.Duration
}

// New builds a client. version is the agent version string.
func New(cfg Config, dataDir, version string) *Client {
	cfg.APIURL = strings.TrimRight(cfg.APIURL, "/")
	return &Client{
		cfg:     cfg,
		dataDir: dataDir,
		http:    &http.Client{Timeout: 15 * time.Second},
		version: version,
	}
}

// Validate checks the client configuration, accounting for any
// already-persisted state in dataDir.
func (c *Client) Validate() error {
	if !c.Enabled() {
		return nil
	}
	if c.cfg.APIURL == "" {
		return errors.New("CLOUD_API_URL must be set in cloud mode")
	}
	if c.cfg.NodeKey == "" {
		if _, ok := c.loadState(); !ok {
			if c.cfg.RegistrationToken == "" {
				return errors.New("CLOUD_REGISTRATION_TOKEN or CLOUD_NODE_KEY is required")
			}
			if c.cfg.NodeName == "" {
				return errors.New("CLOUD_NODE_NAME is required to register")
			}
			if c.cfg.TunnelHostname == "" {
				return errors.New("CLOUD_TUNNEL_HOSTNAME is required to register")
			}
		}
	}
	return nil
}

// Enabled reports whether cloud mode should run: configured
// now, or registered before (persisted key, token env removed).
func (c *Client) Enabled() bool {
	if c.cfg.Enabled() {
		return true
	}
	_, ok := c.loadState()
	return ok
}

func (c *Client) statePath() string {
	return filepath.Join(c.dataDir, stateFile)
}

func (c *Client) loadState() (State, bool) {
	raw, err := os.ReadFile(c.statePath())
	if err != nil {
		return State{}, false
	}
	var state State
	if err := json.Unmarshal(raw, &state); err != nil || state.NodeKey == "" {
		return State{}, false
	}
	return state, true
}

func (c *Client) saveState(state State) error {
	if err := os.MkdirAll(c.dataDir, 0o755); err != nil {
		return err
	}
	raw, err := json.Marshal(state)
	if err != nil {
		return err
	}
	tmp := c.statePath() + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, c.statePath())
}

// EnsureRegistered returns the node key, registering with the
// one-time token when no key is persisted or configured yet.
// The caller sets the agent API_KEY to the returned key.
func (c *Client) EnsureRegistered(ctx context.Context) (string, error) {
	if c.cfg.NodeKey != "" {
		return c.cfg.NodeKey, nil
	}
	if state, ok := c.loadState(); ok {
		return state.NodeKey, nil
	}
	if c.cfg.RegistrationToken == "" {
		return "", errors.New("cloud mode: no node key and no registration token")
	}
	payload := map[string]any{
		"registrationToken": c.cfg.RegistrationToken,
		"displayName":       c.cfg.NodeName,
		"tunnelHostname":    c.cfg.TunnelHostname,
		"region":            c.cfg.Region,
		"capacityProfiles":  c.cfg.Capacity,
		"agentVersion":      c.version,
	}
	if c.cfg.ChromeVersion != "" {
		payload["chromeVersion"] = c.cfg.ChromeVersion
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	resp, err := c.post(ctx, "/v1/nodes:register", "", body)
	if err != nil {
		return "", fmt.Errorf("register node: %w", err)
	}
	var result struct {
		Name    string `json:"name"`
		NodeKey string `json:"nodeKey"`
	}
	if err := json.Unmarshal(resp, &result); err != nil || result.NodeKey == "" {
		return "", errors.New("register node: response missing nodeKey")
	}
	nodeID := strings.TrimPrefix(result.Name, "nodes/")
	if err := c.saveState(State{NodeID: nodeID, NodeKey: result.NodeKey}); err != nil {
		return "", fmt.Errorf("persist node key: %w", err)
	}
	log.Printf("cloudnode: registered as %s (%s)", c.cfg.NodeName, result.Name)
	return result.NodeKey, nil
}

// Heartbeat posts one capacity report.
func (c *Client) Heartbeat(ctx context.Context, nodeKey string) error {
	running := 0
	if c.RunningProfiles != nil {
		running = c.RunningProfiles(ctx)
	}
	payload := map[string]any{
		"runningProfiles":  running,
		"capacityProfiles": c.cfg.Capacity,
		"agentVersion":     c.version,
	}
	if c.cfg.Region != "" {
		payload["region"] = c.cfg.Region
	}
	if c.cfg.ChromeVersion != "" {
		payload["chromeVersion"] = c.cfg.ChromeVersion
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	_, err = c.post(ctx, "/v1/nodes:heartbeat", nodeKey, body)
	if err != nil {
		return fmt.Errorf("heartbeat: %w", err)
	}
	return nil
}

// HTTPError is a non-2xx control-plane response.
type HTTPError struct {
	Path   string
	Status int
	Body   string
}

func (e *HTTPError) Error() string {
	return fmt.Sprintf("%s: HTTP %d: %s", e.Path, e.Status, e.Body)
}

// registrationRejected reports whether a registration failure is
// terminal: the one-time token was already consumed, expired, or
// is invalid, so retrying with the same token can never succeed.
func registrationRejected(err error) bool {
	var httpErr *HTTPError
	if !errors.As(err, &httpErr) {
		return false
	}
	switch httpErr.Status {
	case http.StatusBadRequest, http.StatusUnauthorized,
		http.StatusForbidden, http.StatusConflict, http.StatusGone:
		return true
	}
	return false
}

// RunWithRegistration ensures the node is registered (retrying with
// exponential backoff on transient failures), notifies onKey with the
// active node key, and then runs the heartbeat loop until ctx ends.
// A rejected registration token is terminal and stops the loop.
func (c *Client) RunWithRegistration(ctx context.Context, onKey func(string)) {
	backoff := time.Second
	for {
		key, err := c.EnsureRegistered(ctx)
		if err == nil {
			if onKey != nil {
				onKey(key)
			}
			c.Run(ctx, key)
			return
		}
		if ctx.Err() != nil {
			return
		}
		if registrationRejected(err) {
			log.Printf("cloudnode: registration rejected (%v): the one-time "+
				"registration token was already consumed, expired, or is invalid; "+
				"not retrying — generate a new registration token in Veltab Cloud "+
				"and restart the agent with it", err)
			return
		}
		log.Printf("cloudnode: %v (retry in %s)", err, backoff)
		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < 30*time.Second {
			backoff *= 2
		}
	}
}

// Run heartbeats until ctx ends, backing off on failure. The
// first heartbeat goes out immediately so the node shows
// healthy right after registration.
func (c *Client) Run(ctx context.Context, nodeKey string) {
	interval := c.Interval
	if interval <= 0 {
		interval = 30 * time.Second
	}
	backoff := time.Second
	for {
		if err := c.Heartbeat(ctx, nodeKey); err != nil {
			if ctx.Err() != nil {
				return
			}
			var httpErr *HTTPError
			if errors.As(err, &httpErr) && httpErr.Status == http.StatusUnauthorized {
				log.Printf("cloudnode: heartbeat rejected with 401 Unauthorized (%v): "+
					"the node key is invalid or was revoked; stopping heartbeat — "+
					"the node will show offline in Veltab Cloud until it is "+
					"re-registered with a new registration token", err)
				return
			}
			log.Printf("cloudnode: %v (retry in %s)", err, backoff)
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < interval {
				backoff *= 2
			}
			continue
		}
		backoff = time.Second
		select {
		case <-ctx.Done():
			return
		case <-time.After(interval):
		}
	}
}

func (c *Client) post(ctx context.Context, path, bearer string, body []byte) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		c.cfg.APIURL+path, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("content-type", "application/json")
	if bearer != "" {
		req.Header.Set("authorization", "Bearer "+bearer)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, &HTTPError{
			Path:   path,
			Status: resp.StatusCode,
			Body:   strings.TrimSpace(string(raw)),
		}
	}
	return raw, nil
}
