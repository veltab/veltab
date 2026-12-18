// Package cloudnode connects the agent to Veltab Cloud as a
// self-hosted/BYO node: it exchanges a one-time registration
// token for the long-lived node key, persists the key in the
// data directory, and heartbeats capacity every 30 seconds
// (the control plane marks nodes offline after 90 seconds).
//
// Zero-config tunnel: when the registration response carries a
// tunnel token and hostname (n-<node-id>.veltab.app), the agent
// persists the token (0600) and supervises a bundled cloudflared
// itself — the operator only supplies the registration token.
// A manually configured tunnel hostname (legacy mode, operator
// runs their own tunnel) keeps working unchanged.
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

// defaultSupportedEngines is the engine list advertised to Cloud
// at registration and in heartbeats when CLOUD_SUPPORTED_ENGINES is
// unset. Nodes pull browser images on demand, so a current agent
// supports all known engines; older agents do not send the field and
// Cloud treats absence as adryfish-only.
//
// CLOUD_SUPPORTED_ENGINES overrides the advertised list per node so
// an operator can restrict a host that cannot actually run one
// engine. Concretely, Clearcote headful startup blocks on Rosetta Mac
// nodes (ADR-0020), so a Rosetta node sets CLOUD_SUPPORTED_ENGINES=adryfish
// and is never scheduled Clearcote profiles. Cloud treats the
// reported list as the scheduling contract.
var defaultSupportedEngines = []string{"adryfish", "clearcote", "camoucat"}

// fallbackSupportedEngines is the conservative list used when an
// invalid override is configured but validation was skipped.
var fallbackSupportedEngines = []string{"adryfish"}

// parseSupportedEngines resolves the raw CLOUD_SUPPORTED_ENGINES
// value: empty means the default all-engine list; otherwise it is a
// comma-separated list of known engines (adryfish, clearcote, camoucat), with
// spaces trimmed, empty entries dropped, and duplicates removed while
// preserving order. Unknown engines or an empty parsed list are
// errors naming the offending value.
func parseSupportedEngines(raw string) ([]string, error) {
	if raw == "" {
		return append([]string(nil), defaultSupportedEngines...), nil
	}
	seen := make(map[string]bool)
	engines := make([]string, 0, 3)
	for _, part := range strings.Split(raw, ",") {
		name := strings.TrimSpace(part)
		if name == "" || seen[name] {
			continue
		}
		if name != "adryfish" && name != "clearcote" && name != "camoucat" {
			return nil, fmt.Errorf("CLOUD_SUPPORTED_ENGINES: unknown engine %q (known: adryfish, clearcote, camoucat)", name)
		}
		seen[name] = true
		engines = append(engines, name)
	}
	if len(engines) == 0 {
		return nil, fmt.Errorf("CLOUD_SUPPORTED_ENGINES %q lists no engines (known: adryfish, clearcote, camoucat)", raw)
	}
	return engines, nil
}

// resolveSupportedEngines returns the advertised engine list, falling
// back to adryfish-only with a warning when the configured override is
// invalid and the config was not validated.
func resolveSupportedEngines(raw string) []string {
	engines, err := parseSupportedEngines(raw)
	if err != nil {
		log.Printf("cloudnode: invalid CLOUD_SUPPORTED_ENGINES value %q (%v); falling back to supportedEngines [adryfish]", raw, err)
		return append([]string(nil), fallbackSupportedEngines...)
	}
	return engines
}

// Config is the cloud-mode configuration from the environment.
type Config struct {
	// APIURL is the control-plane base, e.g. https://veltab.app/api.
	APIURL string
	// RegistrationToken is the one-time vtr_ token; only needed
	// until the node key is persisted.
	RegistrationToken string
	// NodeKey is a previously exchanged vtn_ key, if provided
	// directly instead of via the state file.
	NodeKey string
	// NodeName is optional: registration defaults to the host
	// name when unset.
	NodeName string
	// TunnelHostname is the legacy manual mode: the operator
	// runs their own tunnel for this hostname. Optional; when
	// unset, Cloud assigns an n-<node-id>.veltab.app hostname and
	// returns a tunnel token the agent runs cloudflared with.
	TunnelHostname string
	// TunnelToken is an explicit Cloudflare Tunnel token,
	// overriding the one from registration/state.
	TunnelToken string
	// CloudflaredPath is the cloudflared binary; empty means
	// "cloudflared" on PATH (bundled in the agent image).
	CloudflaredPath string
	Region          string
	Capacity        int
	ChromeVersion   string
	// SupportedEngines is the raw CLOUD_SUPPORTED_ENGINES override
	// (comma-separated). Empty advertises all known engines.
	SupportedEngines string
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
	if _, err := parseSupportedEngines(c.SupportedEngines); err != nil {
		return fmt.Errorf("validate cloud config: %w", err)
	}
	// Node name and tunnel hostname are optional: the name
	// defaults to the host name and Cloud assigns the tunnel.
	return nil
}

// State is the persisted registration result (0600 in data dir).
// TunnelToken is a secret: it is only ever written to the 0600
// state/token files, never logged.
type State struct {
	NodeID         string `json:"nodeId"`
	NodeKey        string `json:"nodeKey"`
	TunnelHostname string `json:"tunnelHostname,omitempty"`
	TunnelToken    string `json:"tunnelToken,omitempty"`
}

const stateFile = "cloud-node.json"

// Client talks to the control plane node endpoints.
type Client struct {
	cfg     Config
	dataDir string
	http    *http.Client
	version string
	// engines is the resolved list advertised to Cloud.
	engines []string
	// RunningProfiles reports the live running count for
	// heartbeats; nil reports 0.
	RunningProfiles func(ctx context.Context) int
	// Interval between heartbeats; zero means 30s.
	Interval time.Duration
	// Tunnel restart backoff bounds; zero means 1s..30s.
	tunnelMinBackoff time.Duration
	tunnelMaxBackoff time.Duration
}

// New builds a client. version is the agent version string.
func New(cfg Config, dataDir, version string) *Client {
	cfg.APIURL = strings.TrimRight(cfg.APIURL, "/")
	return &Client{
		cfg:     cfg,
		dataDir: dataDir,
		http:    &http.Client{Timeout: 15 * time.Second},
		version: version,
		engines: resolveSupportedEngines(cfg.SupportedEngines),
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
	if _, err := parseSupportedEngines(c.cfg.SupportedEngines); err != nil {
		return fmt.Errorf("validate cloud config: %w", err)
	}
	if c.cfg.NodeKey == "" {
		if _, ok := c.loadState(); !ok {
			if c.cfg.RegistrationToken == "" {
				return errors.New("CLOUD_REGISTRATION_TOKEN or CLOUD_NODE_KEY is required")
			}
			// Node name defaults to the host name; the tunnel
			// hostname is assigned by Cloud unless the operator
			// configured a manual tunnel.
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
		"displayName":       c.nodeName(),
		"region":            c.cfg.Region,
		"capacityProfiles":  c.cfg.Capacity,
		"agentVersion":      c.version,
		"supportedEngines":  c.engines,
	}
	if c.cfg.TunnelHostname != "" {
		// Legacy manual tunnel: tell Cloud where to reach us.
		// Omitted in zero-config mode so Cloud assigns a
		// n-<node-id>.veltab.app hostname and tunnel token.
		payload["tunnelHostname"] = c.cfg.TunnelHostname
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
	var result registerResponse
	if err := json.Unmarshal(resp, &result); err != nil || result.NodeKey == "" {
		return "", errors.New("register node: response missing nodeKey")
	}
	tunnelToken, tunnelHostname := result.tunnel()
	if tunnelHostname == "" {
		tunnelHostname = c.cfg.TunnelHostname
	}
	state := State{
		NodeID:         strings.TrimPrefix(result.Name, "nodes/"),
		NodeKey:        result.NodeKey,
		TunnelHostname: tunnelHostname,
		TunnelToken:    tunnelToken,
	}
	if err := c.saveState(state); err != nil {
		return "", fmt.Errorf("persist node key: %w", err)
	}
	if tunnelToken != "" {
		if err := c.writeTunnelToken(tunnelToken); err != nil {
			return "", fmt.Errorf("persist tunnel token: %w", err)
		}
	}
	if tunnelHostname != "" {
		log.Printf("cloudnode: registered as %s (%s), tunnel hostname %s",
			c.nodeName(), result.Name, tunnelHostname)
	} else {
		log.Printf("cloudnode: registered as %s (%s)", c.nodeName(), result.Name)
	}
	return result.NodeKey, nil
}

// nodeName is the display name sent at registration: the
// configured name, else the host name, else a fixed fallback.
func (c *Client) nodeName() string {
	if c.cfg.NodeName != "" {
		return c.cfg.NodeName
	}
	if host, err := os.Hostname(); err == nil && host != "" {
		return host
	}
	return "veltab-node"
}

// registerResponse is the control-plane registration result.
// Canonical tunnel fields are tunnelToken/tunnelHostname;
// alias spellings and a nested tunnel object are accepted so a
// control-plane rename cannot strand deployed agents.
type registerResponse struct {
	Name           string `json:"name"`
	NodeKey        string `json:"nodeKey"`
	TunnelToken    string `json:"tunnelToken"`
	TunnelHostname string `json:"tunnelHostname"`

	CloudflareTunnelToken string `json:"cloudflareTunnelToken"`
	TunnelTokenSnake      string `json:"tunnel_token"`
	TunnelHostnameSnake   string `json:"tunnel_hostname"`
	Hostname              string `json:"hostname"`
	Tunnel                *struct {
		Token          string `json:"token"`
		TunnelToken    string `json:"tunnelToken"`
		Hostname       string `json:"hostname"`
		TunnelHostname string `json:"tunnelHostname"`
	} `json:"tunnel"`
}

func (r registerResponse) tunnel() (token, hostname string) {
	token = firstNonEmpty(r.TunnelToken, r.CloudflareTunnelToken,
		r.TunnelTokenSnake)
	hostname = firstNonEmpty(r.TunnelHostname, r.TunnelHostnameSnake,
		r.Hostname)
	if r.Tunnel != nil {
		token = firstNonEmpty(token, r.Tunnel.Token, r.Tunnel.TunnelToken)
		hostname = firstNonEmpty(hostname, r.Tunnel.Hostname,
			r.Tunnel.TunnelHostname)
	}
	return token, hostname
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if v != "" {
			return v
		}
	}
	return ""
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
		"supportedEngines": c.engines,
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
			// Bring the tunnel up alongside heartbeats; on
			// restart this reuses the persisted tunnel token.
			tunnelCtx, cancelTunnel := context.WithCancel(ctx)
			c.startTunnel(tunnelCtx)
			c.Run(ctx, key)
			cancelTunnel()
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
