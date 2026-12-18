// Package profile implements the profile lifecycle service:
// creation with geo-calibrated defaults, container management with
// image-drift recreation, status, snapshots, and backups.
package profile

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/auth"
	"github.com/veltab/veltab/internal/bridge"
	"github.com/veltab/veltab/internal/config"
	"github.com/veltab/veltab/internal/contract"
	"github.com/veltab/veltab/internal/dockerapi"
	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/lease"
	"github.com/veltab/veltab/internal/store"
)

type pullFlight struct {
	done chan struct{}
	err  error
}

var (
	pullMu      sync.Mutex
	pullFlights = map[string]*pullFlight{}
)

func (s *Service) pullImageOnce(ctx context.Context, image, platform string) error {
	key := image + "|" + platform
	pullMu.Lock()
	if flight, ok := pullFlights[key]; ok {
		pullMu.Unlock()
		select {
		case <-flight.done:
			return flight.err
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	flight := &pullFlight{done: make(chan struct{})}
	pullFlights[key] = flight
	pullMu.Unlock()

	// Pull with a detached context bounded by a generous timeout so one caller
	// canceling doesn't abort the shared pull for other waiters.
	pullCtx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	flight.err = s.Docker.PullImage(pullCtx, image, platform)
	cancel()
	close(flight.done)

	pullMu.Lock()
	delete(pullFlights, key)
	pullMu.Unlock()

	if ctx.Err() != nil && flight.err == nil {
		return nil
	}
	return flight.err
}

// Service owns profile operations.
type Service struct {
	Cfg    config.Config
	Store  *store.Store
	Docker *dockerapi.Client
	Geo    *geo.Detector
	Lease  *lease.Manager
	Audit  *audit.Log
}

// Status is a profile plus live runtime state.
type Status struct {
	*store.Profile
	Exists         bool   `json:"exists"`
	Running        bool   `json:"running"`
	CDPReady       bool   `json:"cdpReady"`
	BrowserVersion string `json:"browserVersion,omitempty"`
	// StartedAt is the current running session's start time
	// (docker inspect State.StartedAt, RFC3339Nano, passed
	// through verbatim); empty when not running.
	StartedAt string `json:"startedAt,omitempty"`
	lease.State
}

// Public returns the profile without secrets.
func Public(p *store.Profile) *store.Profile {
	clone := *p
	clone.VNCPassword = ""
	if clone.Proxy != "" {
		// Mask proxy credentials for display.
		if i := strings.Index(clone.Proxy, "://"); i >= 0 {
			if j := strings.Index(clone.Proxy[i+3:], "@"); j >= 0 {
				clone.Proxy = clone.Proxy[:i+3] + "***@" + clone.Proxy[i+3+j+1:]
			}
		}
	}
	return &clone
}

const maxRestoreBytes = 512 << 20

var validProfileID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)

func containerName(id string) string { return "fp-" + id }
func volumeName(id string) string    { return "fp-data-" + id }

var screens = []string{
	"1920x1080x24", "1536x864x24", "1440x900x24",
	"1366x768x24", "2560x1440x24",
}

// CreateSpec is the input for creating a profile. Timezone and
// Language accept "auto" to detect from the exit IP (through the
// proxy when one is set).
type CreateSpec struct {
	Name              string
	Timezone          string
	Language          string
	Proxy             string
	CameraPassthrough bool
	Platform          string
	Engine            string
	Tags              []string
	StartURL          string
	Seed              int64
	Start             bool
}

// Create registers a profile and optionally starts it.
func (s *Service) Create(ctx context.Context, spec CreateSpec) (*store.Profile, error) {
	name, err := ValidateName(spec.Name)
	if err != nil {
		return nil, err
	}
	if s.Store.ProfileByIDOrName(name) != nil {
		return nil, fmt.Errorf("profile name already exists")
	}
	if err := ValidateSeed(spec.Seed, true); err != nil {
		return nil, err
	}
	platform := strings.TrimSpace(spec.Platform)
	if err := ValidatePlatform(platform); err != nil {
		return nil, err
	}
	engine := strings.TrimSpace(spec.Engine)
	if err := ValidateEngine(engine); err != nil {
		return nil, err
	}
	startURL, err := ValidateStartURL(spec.StartURL)
	if err != nil {
		return nil, err
	}
	tags, err := NormalizeTags(spec.Tags)
	if err != nil {
		return nil, err
	}
	proxy := strings.TrimSpace(spec.Proxy)
	if IsMaskedProxy(proxy) {
		return nil, fmt.Errorf("proxy is masked; enter the full proxy URI")
	}
	if proxy != "" {
		if _, err := geo.ValidateProxyURI(ctx, proxy, s.Cfg.AllowPrivateProxy); err != nil {
			return nil, err
		}
	}
	// Validate and normalize explicit timezone/language before the
	// auto-detection fallback fills in the rest.
	timezone, language := strings.TrimSpace(spec.Timezone), strings.TrimSpace(spec.Language)
	if timezone != "" && timezone != "auto" {
		if timezone, err = NormalizeTimezone(timezone); err != nil {
			return nil, err
		}
	}
	if language != "" && language != "auto" {
		if language, err = NormalizeLanguage(language); err != nil {
			return nil, err
		}
	}
	if timezone == "" || timezone == "auto" || language == "" || language == "auto" {
		if detected, err := s.Geo.Detect(ctx, proxy, false); err == nil {
			if timezone == "" || timezone == "auto" {
				timezone = detected.Timezone
			}
			if language == "" || language == "auto" {
				language = detected.Language
			}
		}
	}
	if timezone == "" || timezone == "auto" {
		timezone = "America/New_York"
	}
	if language == "" || language == "auto" {
		language = "en-US"
	}
	seed := spec.Seed
	if seed == 0 {
		n, _ := rand.Int(rand.Reader, big.NewInt(1<<31-1))
		seed = n.Int64() + 1
	}
	p := &store.Profile{
		ID:                auth.RandomID(),
		Name:              name,
		Seed:              seed,
		Timezone:          timezone,
		Language:          language,
		Proxy:             proxy,
		CameraPassthrough: spec.CameraPassthrough,
		Platform:          platform,
		Engine:            engine,
		Tags:              tags,
		StartURL:          startURL,
		VNCPassword:       auth.RandomToken(12),
		CreatedAt:         time.Now().UTC().Format(time.RFC3339),
	}
	if err := s.Store.AddProfile(p); err != nil {
		return nil, err
	}
	if spec.Start {
		if err := s.Start(ctx, p); err != nil {
			return p, fmt.Errorf("start profile: %w", err)
		}
	}
	return p, nil
}

// containerEnv is the profile -> container environment delivery
// channel: every per-profile setting the entrypoint consumes
// arrives here (proxy as PROXY_SERVER, camera passthrough as
// CAMERA_PASSTHROUGH=1, ...). Changing a value recreates the
// container (see EnsureContainer / patch handling).
func (s *Service) containerEnv(p *store.Profile) []string {
	env := []string{
		"FINGERPRINT_SEED=" + strconv.FormatInt(p.Seed, 10),
		// Kept for older browser images whose entrypoint still
		// requires it; current images ignore it and rely on the
		// gateway's scoped takeover token instead.
		"VNC_PASSWORD=" + p.VNCPassword,
		// KasmVNC server-side quality cap for this container
		// (entrypoint renders it into ~/.vnc/kasmvnc.yaml).
		"QUALITY_TIER=" + s.Cfg.QualityTier,
		"TIMEZONE=" + p.Timezone,
		"LANG_CODE=" + p.Language,
		"SCREEN=" + screenForSeed(p.Seed),
		// Fingerprint platform for the entrypoint's
		// --fingerprint-platform flag. Profiles created before
		// the Platform field existed have it empty and keep the
		// historical behaviour (windows, the entrypoint default).
		"FINGERPRINT_PLATFORM=" + effectivePlatform(p.Platform),
		// Fingerprint engine selection. Profiles created before
		// the Engine field existed have it empty and keep the
		// historical adryfish behaviour.
		"BROWSER_ENGINE=" + effectiveEngine(p.Engine),
	}
	if effectiveEngine(p.Engine) == "clearcote" {
		persona := GPUPersonaFor(p.Seed, effectivePlatform(p.Platform))
		env = append(env,
			"GPU_VENDOR="+persona.Vendor,
			"GPU_RENDERER="+persona.Renderer)
	}
	if p.Proxy != "" {
		env = append(env, "PROXY_SERVER="+p.Proxy)
	}
	if p.CameraPassthrough {
		env = append(env, "CAMERA_PASSTHROUGH=1")
	}
	if p.StartURL != "" {
		env = append(env, "START_URL="+p.StartURL)
	}
	return env
}

// effectivePlatform resolves a stored Platform to the value sent
// to the container: the stored value when set, otherwise windows.
func effectivePlatform(platform string) string {
	if platform != "" {
		return platform
	}
	return "windows"
}

// effectiveEngine resolves a stored Engine to the value sent to
// the container: the stored value when set, otherwise adryfish.
func effectiveEngine(engine string) string {
	return EffectiveEngine(engine)
}

// EffectiveEngine resolves a stored Engine to its effective value
// ("clearcote", "adryfish", or "camoucat"; empty means adryfish).
func EffectiveEngine(engine string) string {
	if engine != "" {
		return engine
	}
	return "adryfish"
}

// browserImage selects the browser image for the profile's engine.
func (s *Service) browserImage(p *store.Profile) string {
	switch effectiveEngine(p.Engine) {
	case "clearcote":
		return s.Cfg.BrowserImageClearcote
	case "camoucat":
		return s.Cfg.BrowserImageCamoucat
	}
	return s.Cfg.BrowserImage
}

func (s *Service) createContainer(ctx context.Context, p *store.Profile) error {
	env := s.containerEnv(p)
	return s.Docker.Create(ctx, dockerapi.CreateSpec{
		Name:        containerName(p.ID),
		Image:       s.browserImage(p),
		Platform:    s.Cfg.BrowserPlatform,
		Env:         env,
		Labels:      map[string]string{"fp.profile": p.ID, "fp.managed-by": "veltab"},
		Volume:      volumeName(p.ID),
		Network:     s.Cfg.DockerNetwork,
		MemoryBytes: int64(s.Cfg.ContainerMemoryMB) * 1024 * 1024,
		NanoCPUs:    int64(s.Cfg.ContainerCPUs * 1e9),
		PIDsLimit:   int64(s.Cfg.ContainerPIDsLimit),
	})
}

// EnsureContainer creates the container if missing, recreating it
// when the browser image changed since creation.
func (s *Service) EnsureContainer(ctx context.Context, p *store.Profile) (*dockerapi.ContainerInfo, error) {
	info, err := s.Docker.Inspect(ctx, containerName(p.ID))
	if err != nil {
		return nil, err
	}
	image := s.browserImage(p)
	if info != nil {
		if imageID := s.Docker.ImageID(ctx, image); imageID != "" &&
			info.Image != "" && info.Image != imageID {
			_ = s.Docker.Remove(ctx, containerName(p.ID))
			info = nil
		}
	}
	if info == nil {
		// Zero-config installs have no local browser image yet;
		// pull it (published GHCR image by default) on first use.
		if s.Docker.ImageID(ctx, image) == "" {
			if err := s.pullImageOnce(ctx, image, s.Cfg.BrowserPlatform); err != nil {
				return nil, err
			}
		}
		if err := s.createContainer(ctx, p); err != nil {
			return nil, err
		}
		info, err = s.Docker.Inspect(ctx, containerName(p.ID))
	}
	return info, err
}

// Start ensures the container exists and is running.
func (s *Service) Start(ctx context.Context, p *store.Profile) error {
	info, err := s.EnsureContainer(ctx, p)
	if err != nil {
		return err
	}
	s.Lease.Touch(p.ID)
	if info != nil && info.State.Running {
		return nil
	}
	return s.Docker.Start(ctx, containerName(p.ID))
}

// Stop stops the profile container; login state stays in the volume.
func (s *Service) Stop(ctx context.Context, p *store.Profile) error {
	if effectiveEngine(p.Engine) == "camoucat" {
		if ip := s.RunningIP(ctx, p); ip != "" {
			closeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			if err := bridge.New(ip).Close(closeCtx); err != nil {
				log.Printf("profile %s: bridge close: %v", p.ID, err)
			}
			cancel()
		}
	}
	return s.Docker.Stop(ctx, containerName(p.ID))
}

// Delete removes the profile, optionally with its data volume and snapshots.
func (s *Service) Delete(ctx context.Context, p *store.Profile, deleteData bool) error {
	_ = s.Docker.Remove(ctx, containerName(p.ID))
	if deleteData {
		_ = s.Docker.RemoveVolume(ctx, volumeName(p.ID))
		_ = os.RemoveAll(s.snapshotDir(p.ID))
	}
	if s.Lease != nil {
		s.Lease.Delete(p.ID)
	}
	return s.Store.RemoveProfile(p.ID)
}

// RunningIP returns the container IP if the profile is running.
func (s *Service) RunningIP(ctx context.Context, p *store.Profile) string {
	info, err := s.Docker.Inspect(ctx, containerName(p.ID))
	if err != nil || info == nil || !info.State.Running {
		return ""
	}
	return info.IP(s.Cfg.DockerNetwork)
}

// Statuses returns live status for all given profiles using a single
// Docker container listing and bounded concurrent CDP readiness probes.
func (s *Service) Statuses(ctx context.Context, list []*store.Profile) []Status {
	out := make([]Status, len(list))
	if len(list) == 0 {
		return out
	}
	containers, err := s.Docker.ListContainers(ctx, map[string]string{"fp.managed-by": "veltab"})
	if err != nil {
		for i, p := range list {
			out[i] = s.Status(ctx, p)
		}
		return out
	}
	type probeTarget struct {
		idx int
		ip  string
		p   *store.Profile
	}
	var probes []probeTarget
	for i, p := range list {
		st := Status{Profile: Public(p), State: s.Lease.State(p.ID)}
		if info := containers[containerName(p.ID)]; info != nil {
			st.Exists = true
			st.Running = info.State.Running
			if st.Running {
				st.StartedAt = info.State.StartedAt
				if ip := info.IP(s.Cfg.DockerNetwork); ip != "" {
					probes = append(probes, probeTarget{idx: i, ip: ip, p: p})
				}
			}
		}
		out[i] = st
	}
	if len(probes) > 0 {
		sem := make(chan struct{}, 8)
		var wg sync.WaitGroup
		for _, target := range probes {
			wg.Add(1)
			go func(t probeTarget) {
				defer wg.Done()
				sem <- struct{}{}
				defer func() { <-sem }()
				if version, ok := s.controlReady(ctx, t.p, t.ip); ok {
					out[t.idx].CDPReady = true
					out[t.idx].BrowserVersion = version
				}
			}(target)
		}
		wg.Wait()
	}
	return out
}

// RunningCount returns the number of currently running managed containers.
func (s *Service) RunningCount(ctx context.Context) int {
	containers, err := s.Docker.ListContainers(ctx, map[string]string{"fp.managed-by": "veltab"})
	if err != nil {
		running := 0
		for _, p := range s.Store.Profiles() {
			if info, err := s.Docker.Inspect(ctx, containerName(p.ID)); err == nil && info != nil && info.State.Running {
				running++
			}
		}
		return running
	}
	running := 0
	for _, p := range s.Store.Profiles() {
		if info := containers[containerName(p.ID)]; info != nil && info.State.Running {
			running++
		}
	}
	return running
}

// Status returns live status for one profile.
func (s *Service) Status(ctx context.Context, p *store.Profile) Status {
	st := Status{Profile: Public(p), State: s.Lease.State(p.ID)}
	info, err := s.Docker.Inspect(ctx, containerName(p.ID))
	if err != nil || info == nil {
		return st
	}
	st.Exists = true
	st.Running = info.State.Running
	if st.Running {
		st.StartedAt = info.State.StartedAt
		if ip := info.IP(s.Cfg.DockerNetwork); ip != "" {
			if version, ok := s.controlReady(ctx, p, ip); ok {
				st.CDPReady = true
				st.BrowserVersion = version
			}
		}
	}
	return st
}

// controlReady probes the browser control channel for the profile's
// engine and returns its reported version when ready.
func (s *Service) controlReady(ctx context.Context, p *store.Profile, ip string) (string, bool) {
	if effectiveEngine(p.Engine) != "camoucat" {
		version := cdpVersion(ctx, ip)
		return version, version != ""
	}
	probeCtx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	health, err := bridge.New(ip).Health(probeCtx)
	if err != nil {
		return "", false
	}
	for _, key := range []string{"browserVersion", "version"} {
		if version, ok := health[key].(string); ok && version != "" {
			return version, true
		}
	}
	return "camoucat", true
}

func cdpVersion(ctx context.Context, ip string) string {
	ctx, cancel := context.WithTimeout(ctx, 1500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"http://"+ip+":9222/json/version", nil)
	if err != nil {
		return ""
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()
	var out struct {
		Browser string `json:"Browser"`
	}
	if json.NewDecoder(resp.Body).Decode(&out) != nil {
		return ""
	}
	return out.Browser
}

// Calibrate re-detects timezone/language from the exit IP and
// recreates the container if they changed.
func (s *Service) Calibrate(ctx context.Context, p *store.Profile) (geo.Result, bool, error) {
	detected, err := s.Geo.Detect(ctx, p.Proxy, true)
	if err != nil {
		return detected, false, err
	}
	changed := false
	newTZ := p.Timezone
	newLang := p.Language
	if detected.Timezone != "" && detected.Timezone != p.Timezone {
		newTZ = detected.Timezone
		changed = true
	}
	if detected.Language != "" && detected.Language != p.Language {
		newLang = detected.Language
		changed = true
	}
	if !changed {
		return detected, false, nil
	}
	updated, err := s.Store.UpdateProfile(p.ID, func(cur *store.Profile) error {
		cur.Timezone = newTZ
		cur.Language = newLang
		return nil
	})
	if err != nil {
		return detected, false, err
	}
	if updated != nil {
		p.Timezone = updated.Timezone
		p.Language = updated.Language
	}
	info, _ := s.Docker.Inspect(ctx, containerName(p.ID))
	wasRunning := info != nil && info.State.Running
	_ = s.Docker.Remove(ctx, containerName(p.ID))
	if wasRunning {
		err = s.Start(ctx, p)
	}
	return detected, true, err
}

// DataTar returns a tar of the profile data volume.
func (s *Service) DataTar(ctx context.Context, p *store.Profile) ([]byte, error) {
	if _, err := s.EnsureContainer(ctx, p); err != nil {
		return nil, err
	}
	return s.Docker.ArchiveGet(ctx, containerName(p.ID), "/data")
}

// PutDataTar validates and extracts a data tar into the profile volume.
func (s *Service) PutDataTar(ctx context.Context, p *store.Profile, data []byte) error {
	if err := validateDataTar(data); err != nil {
		return err
	}
	if _, err := s.EnsureContainer(ctx, p); err != nil {
		return err
	}
	return s.Docker.ArchivePut(ctx, containerName(p.ID), "/", data)
}

func validateDataTar(data []byte) error {
	tr := tar.NewReader(bytes.NewReader(data))
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return fmt.Errorf("invalid data tar: %w", err)
		}
		clean := strings.TrimPrefix(hdr.Name, "./")
		if strings.HasPrefix(hdr.Name, "/") || strings.Contains(clean, "..") ||
			(clean != "data" && !strings.HasPrefix(clean, "data/")) {
			return fmt.Errorf("invalid tar entry path %q", hdr.Name)
		}
		if hdr.Typeflag != tar.TypeReg && hdr.Typeflag != tar.TypeRegA && hdr.Typeflag != tar.TypeDir {
			return fmt.Errorf("unsupported tar entry type for %q", hdr.Name)
		}
	}
	return nil
}

// Clone copies login state to a new profile with a fresh seed.
func (s *Service) Clone(ctx context.Context, src *store.Profile, name string) (*store.Profile, error) {
	name, err := ValidateName(name)
	if err != nil {
		return nil, err
	}
	if s.Store.ProfileByIDOrName(name) != nil {
		return nil, fmt.Errorf("profile name already exists")
	}
	data, err := s.DataTar(ctx, src)
	if err != nil {
		return nil, err
	}
	n, _ := rand.Int(rand.Reader, big.NewInt(1<<31-1))
	clone := *src
	clone.ID = auth.RandomID()
	clone.Name = name
	clone.Seed = n.Int64() + 1
	clone.VNCPassword = auth.RandomToken(12)
	clone.CreatedAt = time.Now().UTC().Format(time.RFC3339)
	if err := s.Store.AddProfile(&clone); err != nil {
		return nil, err
	}
	if err := s.PutDataTar(ctx, &clone, data); err != nil {
		return nil, err
	}
	return &clone, nil
}

// Backup builds a full backup archive, optionally encrypted with
// AES-256-GCM (scrypt-derived key, FPB1 container format).
func (s *Service) Backup(ctx context.Context, password string) ([]byte, error) {
	var buf bytes.Buffer
	if err := s.BackupTo(ctx, &buf, password); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// BackupTo streams a full backup archive to w, optionally encrypted
// with AES-256-GCM (scrypt-derived key, FPB1 container format).
func (s *Service) BackupTo(ctx context.Context, w io.Writer, password string) error {
	if password != "" {
		var plain bytes.Buffer
		if err := s.writeBackupArchive(ctx, &plain); err != nil {
			return err
		}
		enc, err := encryptBackup(plain.Bytes(), password)
		if err != nil {
			return err
		}
		_, err = w.Write(enc)
		return err
	}
	return s.writeBackupArchive(ctx, w)
}

func (s *Service) writeBackupArchive(ctx context.Context, w io.Writer) error {
	gz := gzip.NewWriter(w)
	tw := tar.NewWriter(gz)
	allProfiles := s.Store.Profiles()
	manifest, _ := json.MarshalIndent(map[string]any{
		"version":   1,
		"createdAt": time.Now().UTC().Format(time.RFC3339),
		"profiles":  allProfiles,
	}, "", "  ")
	if err := writeTar(tw, "manifest.json", manifest); err != nil {
		return err
	}
	for _, p := range allProfiles {
		data, err := s.DataTar(ctx, p)
		if err != nil {
			return fmt.Errorf("backup %s: %w", p.Name, err)
		}
		if err := writeTar(tw, "profiles/"+p.ID+".tar", data); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return gz.Close()
}

func writeTar(tw *tar.Writer, name string, data []byte) error {
	if err := tw.WriteHeader(&tar.Header{
		Name: name, Mode: 0o600, Size: int64(len(data)),
		ModTime: time.Now(),
	}); err != nil {
		return err
	}
	_, err := tw.Write(data)
	return err
}

func encryptBackup(plain []byte, password string) ([]byte, error) {
	salt := make([]byte, 16)
	iv := make([]byte, 12)
	if _, err := rand.Read(salt); err != nil {
		return nil, err
	}
	if _, err := rand.Read(iv); err != nil {
		return nil, err
	}
	key, err := scryptKey(password, salt)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	sealed := gcm.Seal(nil, iv, plain, nil)
	// FPB1 | salt | iv | tag+ciphertext (tag is last 16 of sealed in
	// Go's Seal layout; the demo format stores tag before ciphertext,
	// so split it out for compatibility).
	tag := sealed[len(sealed)-16:]
	body := sealed[:len(sealed)-16]
	out := append([]byte("FPB1"), salt...)
	out = append(out, iv...)
	out = append(out, tag...)
	out = append(out, body...)
	return out, nil
}

// DecryptBackup reverses encryptBackup.
func DecryptBackup(data []byte, password string) ([]byte, error) {
	if len(data) < 48 || string(data[:4]) != "FPB1" {
		return data, nil
	}
	if password == "" {
		return nil, fmt.Errorf("backup is encrypted; password required")
	}
	salt, iv, tag, body := data[4:20], data[20:32], data[32:48], data[48:]
	key, err := scryptKey(password, salt)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	plain, err := gcm.Open(nil, iv, append(body, tag...), nil)
	if err != nil {
		return nil, fmt.Errorf("wrong backup password")
	}
	return plain, nil
}

// Restore imports a backup archive. Existing profiles are skipped
// unless overwrite is true.
func (s *Service) Restore(ctx context.Context, data []byte, password string, overwrite bool) (restored, skipped []string, err error) {
	data, err = DecryptBackup(data, password)
	if err != nil {
		return nil, nil, err
	}
	if gz, gzErr := gzip.NewReader(bytes.NewReader(data)); gzErr == nil {
		defer gz.Close()
		uncompressed, readErr := io.ReadAll(io.LimitReader(gz, maxRestoreBytes+1))
		if readErr != nil {
			return nil, nil, readErr
		}
		if int64(len(uncompressed)) > maxRestoreBytes {
			return nil, nil, fmt.Errorf("backup exceeds %d MB uncompressed limit", maxRestoreBytes>>20)
		}
		data = uncompressed
	}
	entries := map[string][]byte{}
	tr := tar.NewReader(bytes.NewReader(data))
	var totalTar int64
	for {
		header, tarErr := tr.Next()
		if tarErr == io.EOF {
			break
		}
		if tarErr != nil {
			return nil, nil, tarErr
		}
		content, readErr := io.ReadAll(io.LimitReader(tr, maxRestoreBytes+1))
		if readErr != nil {
			return nil, nil, readErr
		}
		totalTar += int64(len(content))
		if totalTar > maxRestoreBytes {
			return nil, nil, fmt.Errorf("backup archive exceeds %d MB limit", maxRestoreBytes>>20)
		}
		entries[header.Name] = content
	}
	var manifest struct {
		Profiles []*store.Profile `json:"profiles"`
	}
	if json.Unmarshal(entries["manifest.json"], &manifest) != nil {
		return nil, nil, fmt.Errorf("manifest.json not found in backup")
	}
	for _, mp := range manifest.Profiles {
		if mp == nil || !validProfileID.MatchString(mp.ID) {
			return restored, skipped, fmt.Errorf("invalid profile id in backup manifest")
		}
		if mp.Name, err = ValidateName(mp.Name); err != nil {
			return restored, skipped, fmt.Errorf("invalid profile name in backup manifest: %w", err)
		}
		if err := ValidateSeed(mp.Seed, false); err != nil {
			return restored, skipped, fmt.Errorf("invalid seed for profile %q in backup manifest", mp.Name)
		}
		mp.Platform = strings.TrimSpace(mp.Platform)
		if err := ValidatePlatform(mp.Platform); err != nil {
			return restored, skipped, fmt.Errorf("invalid platform for profile %q in backup manifest: %w", mp.Name, err)
		}
		mp.Engine = strings.TrimSpace(mp.Engine)
		if err := ValidateEngine(mp.Engine); err != nil {
			return restored, skipped, fmt.Errorf("invalid engine for profile %q in backup manifest: %w", mp.Name, err)
		}
		if mp.Proxy != "" {
			if _, err := geo.ValidateProxyURI(ctx, mp.Proxy, s.Cfg.AllowPrivateProxy); err != nil {
				return restored, skipped, fmt.Errorf("invalid proxy for profile %q in backup manifest: %w", mp.Name, err)
			}
		}
		if mp.VNCPassword == "" {
			mp.VNCPassword = auth.RandomToken(12)
		}
		if mp.Timezone != "" {
			if mp.Timezone, err = NormalizeTimezone(mp.Timezone); err != nil {
				return restored, skipped, err
			}
		}
		if mp.Language != "" {
			if mp.Language, err = NormalizeLanguage(mp.Language); err != nil {
				return restored, skipped, err
			}
		}
		if mp.StartURL, err = ValidateStartURL(mp.StartURL); err != nil {
			return restored, skipped, err
		}
		if mp.Tags, err = NormalizeTags(mp.Tags); err != nil {
			return restored, skipped, err
		}
		existing := s.Store.ProfileByIDOrName(mp.ID)
		if existing == nil {
			existing = s.Store.ProfileByIDOrName(mp.Name)
		}
		if existing != nil && !overwrite {
			skipped = append(skipped, mp.Name)
			continue
		}
		if existing != nil {
			_ = s.Delete(ctx, existing, true)
		}
		if err := s.Store.AddProfile(mp); err != nil {
			return restored, skipped, err
		}
		if dataTar, ok := entries["profiles/"+mp.ID+".tar"]; ok {
			if err := s.PutDataTar(ctx, mp, dataTar); err != nil {
				return restored, skipped, err
			}
		}
		restored = append(restored, mp.Name)
	}
	return restored, skipped, nil
}

// Snapshot is one stored profile snapshot.
type Snapshot struct {
	Name      string `json:"name"`
	Size      int64  `json:"size"`
	CreatedAt string `json:"createdAt"`
}

func (s *Service) snapshotDir(profileID string) string {
	return filepath.Join(s.Cfg.DataDir, "snapshots", profileID)
}

// Snapshots lists snapshots for a profile.
func (s *Service) Snapshots(profileID string) []Snapshot {
	files, _ := os.ReadDir(s.snapshotDir(profileID))
	var out []Snapshot
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".tar") {
			continue
		}
		info, err := f.Info()
		if err != nil {
			continue
		}
		out = append(out, Snapshot{
			Name:      f.Name(),
			Size:      info.Size(),
			CreatedAt: info.ModTime().UTC().Format(time.RFC3339),
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// CreateSnapshot stores a data-volume snapshot, then prunes the
// oldest snapshots beyond the per-profile cap
// (contract.MaxSnapshotsPerProfile, shared with Cloud).
func (s *Service) CreateSnapshot(ctx context.Context, p *store.Profile, label string) (string, error) {
	label = sanitizeLabel(label)
	name := time.Now().UTC().Format("2006-01-02T15-04-05-000Z") + "-" + label + ".tar"
	data, err := s.DataTar(ctx, p)
	if err != nil {
		return "", err
	}
	dir := s.snapshotDir(p.ID)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	if err := os.WriteFile(filepath.Join(dir, name), data, 0o600); err != nil {
		return "", err
	}
	s.pruneSnapshots(p)
	return name, nil
}

// pruneSnapshots deletes the oldest snapshots beyond the
// per-profile cap and records each deletion in the audit log.
// Snapshot names carry a UTC timestamp prefix, so the name-sorted
// list from Snapshots is oldest first.
func (s *Service) pruneSnapshots(p *store.Profile) {
	snapshots := s.Snapshots(p.ID)
	for len(snapshots) > contract.MaxSnapshotsPerProfile {
		oldest := snapshots[0]
		snapshots = snapshots[1:]
		s.DeleteSnapshot(p.ID, oldest.Name)
		if s.Audit != nil {
			s.Audit.Record("system", "snapshot_prune", map[string]any{
				"profile": p.Name,
				"name":    oldest.Name,
				"limit":   contract.MaxSnapshotsPerProfile,
			})
		}
	}
}

// RestoreSnapshot rolls a profile back to a snapshot.
func (s *Service) RestoreSnapshot(ctx context.Context, p *store.Profile, name string) error {
	data, err := os.ReadFile(filepath.Join(s.snapshotDir(p.ID), filepath.Base(name)))
	if err != nil {
		return fmt.Errorf("snapshot not found")
	}
	info, _ := s.Docker.Inspect(ctx, containerName(p.ID))
	wasRunning := info != nil && info.State.Running
	if wasRunning {
		_ = s.Stop(ctx, p)
	}
	if err := s.PutDataTar(ctx, p, data); err != nil {
		return err
	}
	if wasRunning {
		return s.Start(ctx, p)
	}
	return nil
}

// DeleteSnapshot removes a snapshot file.
func (s *Service) DeleteSnapshot(profileID, name string) {
	_ = os.Remove(filepath.Join(s.snapshotDir(profileID), filepath.Base(name)))
}

func sanitizeLabel(label string) string {
	if label == "" {
		label = "manual"
	}
	var b strings.Builder
	for _, r := range label {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' ||
			r >= '0' && r <= '9' || r == '-' || r == '_' {
			b.WriteRune(r)
		} else {
			b.WriteRune('-')
		}
	}
	out := b.String()
	if len(out) > 40 {
		out = out[:40]
	}
	return out
}
