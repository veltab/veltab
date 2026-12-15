// Package dockerapi is a minimal Docker Engine API client over the
// unix socket. Only the operations the agent needs are implemented.
package dockerapi

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Client talks to the Docker daemon.
type Client struct {
	http   *http.Client
	stream *http.Client
}

// New creates a client for the given socket path.
func New(socketPath string) *Client {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "unix", socketPath)
		},
	}
	return &Client{
		http:   &http.Client{Timeout: 60 * time.Second, Transport: transport},
		stream: &http.Client{Transport: transport},
	}
}

func (c *Client) do(ctx context.Context, method, path string, body any) (int, []byte, error) {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://docker/v1.44"+path, reader)
	if err != nil {
		return 0, nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("docker %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	return resp.StatusCode, data, err
}

// ContainerInfo is the subset of inspect output the agent uses.
type ContainerInfo struct {
	Image string `json:"Image"`
	// CreatedAt and Labels are populated by ListContainers (the
	// list endpoint carries them; inspect parsing leaves them zero).
	CreatedAt time.Time
	Labels    map[string]string
	State     struct {
		Running   bool   `json:"Running"`
		StartedAt string `json:"StartedAt"`
		Health    *struct {
			Status string `json:"Status"`
		} `json:"Health,omitempty"`
	} `json:"State"`
	NetworkSettings struct {
		Networks map[string]struct {
			IPAddress string `json:"IPAddress"`
		} `json:"Networks"`
	} `json:"NetworkSettings"`
}

// IP returns the container IP on the given network, if any.
func (info *ContainerInfo) IP(network string) string {
	if n, ok := info.NetworkSettings.Networks[network]; ok && n.IPAddress != "" {
		return n.IPAddress
	}
	for _, n := range info.NetworkSettings.Networks {
		if n.IPAddress != "" {
			return n.IPAddress
		}
	}
	return ""
}

// Inspect returns container info, or nil if it does not exist.
func (c *Client) Inspect(ctx context.Context, name string) (*ContainerInfo, error) {
	status, data, err := c.do(ctx, http.MethodGet, "/containers/"+name+"/json", nil)
	if err != nil {
		return nil, err
	}
	if status == http.StatusNotFound {
		return nil, nil
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("inspect %s: status %d: %s", name, status, data)
	}
	var info ContainerInfo
	if err := json.Unmarshal(data, &info); err != nil {
		return nil, err
	}
	return &info, nil
}

// ListContainers returns container info keyed by container name (without leading "/"),
// optionally filtered by Docker labels.
func (c *Client) ListContainers(ctx context.Context, labels map[string]string) (map[string]*ContainerInfo, error) {
	path := "/containers/json?all=true"
	if len(labels) > 0 {
		labelFilters := make([]string, 0, len(labels))
		for k, v := range labels {
			if v == "" {
				labelFilters = append(labelFilters, k)
			} else {
				labelFilters = append(labelFilters, k+"="+v)
			}
		}
		rawFilters, err := json.Marshal(map[string][]string{"label": labelFilters})
		if err != nil {
			return nil, err
		}
		path += "&filters=" + url.QueryEscape(string(rawFilters))
	}
	status, data, err := c.do(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("list containers: status %d: %s", status, data)
	}
	var listed []struct {
		Names           []string          `json:"Names"`
		ImageID         string            `json:"ImageID"`
		Image           string            `json:"Image"`
		State           string            `json:"State"`
		Created         int64             `json:"Created"`
		Labels          map[string]string `json:"Labels"`
		NetworkSettings struct {
			Networks map[string]struct {
				IPAddress string `json:"IPAddress"`
			} `json:"Networks"`
		} `json:"NetworkSettings"`
	}
	if err := json.Unmarshal(data, &listed); err != nil {
		return nil, err
	}
	out := make(map[string]*ContainerInfo, len(listed))
	for _, item := range listed {
		info := &ContainerInfo{
			Image:  item.ImageID,
			Labels: item.Labels,
		}
		if item.Created > 0 {
			info.CreatedAt = time.Unix(item.Created, 0).UTC()
		}
		if info.Image == "" {
			info.Image = item.Image
		}
		info.State.Running = item.State == "running"
		info.NetworkSettings.Networks = item.NetworkSettings.Networks
		for _, n := range item.Names {
			out[strings.TrimPrefix(n, "/")] = info
		}
	}
	return out, nil
}

// ImageID returns the current image ID for a tag, or "" if absent.
func (c *Client) ImageID(ctx context.Context, image string) string {
	status, data, err := c.do(ctx, http.MethodGet, "/images/"+url.PathEscape(image)+"/json", nil)
	if err != nil || status != http.StatusOK {
		return ""
	}
	var out struct {
		ID string `json:"Id"`
	}
	_ = json.Unmarshal(data, &out)
	return out.ID
}

// PullImage pulls an image from its registry. Unlike the other
// calls it has no client timeout: a first browser-image pull can
// take minutes on a slow link, bounded only by ctx.
func (c *Client) PullImage(ctx context.Context, image, platform string) error {
	fromImage, tag := splitImageTag(image)
	query := url.Values{"fromImage": {fromImage}}
	if tag != "" {
		query.Set("tag", tag)
	}
	if platform != "" {
		query.Set("platform", platform)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		"http://docker/v1.44/images/create?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	client := &http.Client{Transport: c.http.Transport}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("pull %s: %w", image, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		return fmt.Errorf("pull %s: status %d: %s", image, resp.StatusCode, data)
	}
	// The pull progress stream reports failures as JSON error
	// objects on an otherwise-200 response.
	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 1<<20)
	for scanner.Scan() {
		var event struct {
			Error string `json:"error"`
		}
		if json.Unmarshal(scanner.Bytes(), &event) == nil && event.Error != "" {
			return fmt.Errorf("pull %s: %s", image, event.Error)
		}
	}
	return scanner.Err()
}

// splitImageTag splits "repo/name:tag" into name and tag. A
// digest reference ("name@sha256:...") stays whole with no tag,
// as does an untagged name (Docker defaults to latest).
func splitImageTag(image string) (name, tag string) {
	if strings.Contains(image, "@") {
		return image, ""
	}
	if i := strings.LastIndex(image, ":"); i > strings.LastIndex(image, "/") {
		return image[:i], image[i+1:]
	}
	return image, ""
}

// CreateSpec describes a profile container.
type CreateSpec struct {
	Name        string
	Image       string
	Platform    string
	Env         []string
	Labels      map[string]string
	Volume      string
	Network     string
	MemoryBytes int64
	NanoCPUs    int64
	PIDsLimit   int64
}

// Create creates (but does not start) a profile container.
func (c *Client) Create(ctx context.Context, spec CreateSpec) error {
	hostConfig := map[string]any{
		"Binds":         []string{spec.Volume + ":/data"},
		"NetworkMode":   spec.Network,
		"ShmSize":       1024 * 1024 * 1024,
		"Init":          true,
		"RestartPolicy": map[string]any{"Name": "unless-stopped"},
		"CapDrop":       []string{"ALL"},
		"CapAdd":        []string{"CHOWN", "SETUID", "SETGID", "DAC_OVERRIDE"},
		"SecurityOpt":   []string{"no-new-privileges:true"},
		"LogConfig": map[string]any{
			"Type":   "json-file",
			"Config": map[string]string{"max-size": "10m", "max-file": "3"},
		},
	}
	if spec.MemoryBytes > 0 {
		hostConfig["Memory"] = spec.MemoryBytes
	}
	if spec.NanoCPUs > 0 {
		hostConfig["NanoCpus"] = spec.NanoCPUs
	}
	if spec.PIDsLimit > 0 {
		hostConfig["PidsLimit"] = spec.PIDsLimit
	}
	body := map[string]any{
		"Image":      spec.Image,
		"Env":        spec.Env,
		"Labels":     spec.Labels,
		"HostConfig": hostConfig,
	}
	path := "/containers/create?name=" + url.QueryEscape(spec.Name) +
		"&platform=" + url.QueryEscape(spec.Platform)
	status, data, err := c.do(ctx, http.MethodPost, path, body)
	if err != nil {
		return err
	}
	if status != http.StatusCreated {
		return fmt.Errorf("create %s: status %d: %s", spec.Name, status, data)
	}
	return nil
}

// Start starts a container.
func (c *Client) Start(ctx context.Context, name string) error {
	status, data, err := c.do(ctx, http.MethodPost, "/containers/"+name+"/start", nil)
	if err != nil {
		return err
	}
	if status != http.StatusNoContent && status != http.StatusNotModified {
		return fmt.Errorf("start %s: status %d: %s", name, status, data)
	}
	return nil
}

// Stop stops a container with a grace period.
func (c *Client) Stop(ctx context.Context, name string) error {
	status, data, err := c.do(ctx, http.MethodPost, "/containers/"+name+"/stop?t=10", nil)
	if err != nil {
		return err
	}
	if status != http.StatusNoContent && status != http.StatusNotModified && status != http.StatusNotFound {
		return fmt.Errorf("stop %s: status %d: %s", name, status, data)
	}
	return nil
}

// Restart restarts a container.
func (c *Client) Restart(ctx context.Context, name string) error {
	status, data, err := c.do(ctx, http.MethodPost, "/containers/"+name+"/restart?t=10", nil)
	if err != nil {
		return err
	}
	if status != http.StatusNoContent {
		return fmt.Errorf("restart %s: status %d: %s", name, status, data)
	}
	return nil
}

// Remove force-removes a container.
func (c *Client) Remove(ctx context.Context, name string) error {
	status, data, err := c.do(ctx, http.MethodDelete, "/containers/"+name+"?force=true", nil)
	if err != nil {
		return err
	}
	if status != http.StatusNoContent && status != http.StatusNotFound {
		return fmt.Errorf("remove %s: status %d: %s", name, status, data)
	}
	return nil
}

// RemoveVolume force-removes a volume.
func (c *Client) RemoveVolume(ctx context.Context, name string) error {
	status, data, err := c.do(ctx, http.MethodDelete, "/volumes/"+name+"?force=true", nil)
	if err != nil {
		return err
	}
	if status != http.StatusNoContent && status != http.StatusNotFound {
		return fmt.Errorf("remove volume %s: status %d: %s", name, status, data)
	}
	return nil
}

// ArchiveGetStream returns a streaming tar reader of a path inside the container.
func (c *Client) ArchiveGetStream(ctx context.Context, name, path string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"http://docker/v1.44/containers/"+name+"/archive?path="+url.QueryEscape(path), nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.stream.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		_ = resp.Body.Close()
		return nil, fmt.Errorf("archive get %s %s: status %d", name, path, resp.StatusCode)
	}
	return resp.Body, nil
}

// ArchiveGet returns a tar of a path inside the container.
func (c *Client) ArchiveGet(ctx context.Context, name, path string) ([]byte, error) {
	rc, err := c.ArchiveGetStream(ctx, name, path)
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(rc)
}

// ArchivePut extracts a tar into the container at path.
func (c *Client) ArchivePut(ctx context.Context, name, path string, tarData []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut,
		"http://docker/v1.44/containers/"+name+"/archive?path="+url.QueryEscape(path),
		bytes.NewReader(tarData))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-tar")
	resp, err := c.stream.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		data, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("archive put %s: status %d: %s", name, resp.StatusCode, data)
	}
	return nil
}

// Logs returns demultiplexed container logs.
func (c *Client) Logs(ctx context.Context, name string) (string, error) {
	status, data, err := c.do(ctx, http.MethodGet,
		"/containers/"+name+"/logs?stdout=1&stderr=1&tail=200", nil)
	if err != nil {
		return "", err
	}
	if status != http.StatusOK {
		return "", fmt.Errorf("logs %s: status %d: %s", name, status, data)
	}
	return demultiplex(data), nil
}

func demultiplex(data []byte) string {
	var out bytes.Buffer
	for len(data) >= 8 {
		length := int(uint32(data[4])<<24 | uint32(data[5])<<16 | uint32(data[6])<<8 | uint32(data[7]))
		data = data[8:]
		if length < 0 || length > len(data) {
			if length > len(data) {
				out.Write(data)
			}
			break
		}
		out.Write(data[:length])
		data = data[length:]
	}
	if out.Len() == 0 {
		return string(data)
	}
	return out.String()
}

// Exec runs a command in the container and returns its output.
func (c *Client) Exec(ctx context.Context, name string, cmd []string) (string, error) {
	status, data, err := c.do(ctx, http.MethodPost, "/containers/"+name+"/exec",
		map[string]any{"Cmd": cmd, "AttachStdout": true, "AttachStderr": true})
	if err != nil {
		return "", err
	}
	if status != http.StatusCreated {
		return "", fmt.Errorf("exec create: status %d: %s", status, data)
	}
	var created struct {
		ID string `json:"Id"`
	}
	if err := json.Unmarshal(data, &created); err != nil {
		return "", err
	}
	startStatus, out, err := c.do(ctx, http.MethodPost, "/exec/"+created.ID+"/start",
		map[string]any{"Detach": false})
	if err != nil {
		return "", err
	}
	if startStatus != http.StatusOK {
		return "", fmt.Errorf("exec start %s: status %d: %s", name, startStatus, out)
	}
	return demultiplex(out), nil
}

// EnsureNetwork creates the profile network if missing.
func (c *Client) EnsureNetwork(ctx context.Context, name string) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	_, _, _ = c.do(ctx, http.MethodPost, "/networks/create",
		map[string]any{"Name": name, "Driver": "bridge"})
}
