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
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/veltab/veltab/internal/audit"
	"github.com/veltab/veltab/internal/auth"
	"github.com/veltab/veltab/internal/config"
	"github.com/veltab/veltab/internal/contract"
	"github.com/veltab/veltab/internal/dockerapi"
	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/lease"
	"github.com/veltab/veltab/internal/store"
)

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
	Name     string
	Timezone string
	Language string
	Proxy    string
	Tags     []string
	StartURL string
	Seed     int64
	Start    bool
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
		ID:          auth.RandomID(),
		Name:        name,
		Seed:        seed,
		Timezone:    timezone,
		Language:    language,
		Proxy:       proxy,
		Tags:        tags,
		StartURL:    startURL,
		VNCPassword: auth.RandomToken(12),
		CreatedAt:   time.Now().UTC().Format(time.RFC3339),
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

func (s *Service) createContainer(ctx context.Context, p *store.Profile) error {
	env := []string{
		"FINGERPRINT_SEED=" + strconv.FormatInt(p.Seed, 10),
		// Kept for older browser images whose entrypoint still
		// requires it; current images ignore it and rely on the
		// gateway's scoped takeover token instead.
		"VNC_PASSWORD=" + p.VNCPassword,
		"TIMEZONE=" + p.Timezone,
		"LANG_CODE=" + p.Language,
		"SCREEN=" + screenForSeed(p.Seed),
	}
	if p.Proxy != "" {
		env = append(env, "PROXY_SERVER="+p.Proxy)
	}
	if p.StartURL != "" {
		env = append(env, "START_URL="+p.StartURL)
	}
	return s.Docker.Create(ctx, dockerapi.CreateSpec{
		Name:        containerName(p.ID),
		Image:       s.Cfg.BrowserImage,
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
	if info != nil {
		if imageID := s.Docker.ImageID(ctx, s.Cfg.BrowserImage); imageID != "" &&
			info.Image != "" && info.Image != imageID {
			_ = s.Docker.Remove(ctx, containerName(p.ID))
			info = nil
		}
	}
	if info == nil {
		// Zero-config installs have no local browser image yet;
		// pull it (published GHCR image by default) on first use.
		if s.Docker.ImageID(ctx, s.Cfg.BrowserImage) == "" {
			if err := s.Docker.PullImage(ctx, s.Cfg.BrowserImage,
				s.Cfg.BrowserPlatform); err != nil {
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
	return s.Docker.Stop(ctx, containerName(p.ID))
}

// Delete removes the profile, optionally with its data volume.
func (s *Service) Delete(ctx context.Context, p *store.Profile, deleteData bool) error {
	_ = s.Docker.Remove(ctx, containerName(p.ID))
	if deleteData {
		_ = s.Docker.RemoveVolume(ctx, volumeName(p.ID))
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
		if ip := info.IP(s.Cfg.DockerNetwork); ip != "" {
			if version := cdpVersion(ctx, ip); version != "" {
				st.CDPReady = true
				st.BrowserVersion = version
			}
		}
	}
	return st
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

// PutDataTar extracts a data tar into the profile volume.
func (s *Service) PutDataTar(ctx context.Context, p *store.Profile, data []byte) error {
	if _, err := s.EnsureContainer(ctx, p); err != nil {
		return err
	}
	return s.Docker.ArchivePut(ctx, containerName(p.ID), "/", data)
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
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	manifest, _ := json.MarshalIndent(map[string]any{
		"version":   1,
		"createdAt": time.Now().UTC().Format(time.RFC3339),
		"profiles":  s.Store.Profiles(),
	}, "", "  ")
	if err := writeTar(tw, "manifest.json", manifest); err != nil {
		return nil, err
	}
	for _, p := range s.Store.Profiles() {
		data, err := s.DataTar(ctx, p)
		if err != nil {
			return nil, fmt.Errorf("backup %s: %w", p.Name, err)
		}
		if err := writeTar(tw, "profiles/"+p.ID+".tar", data); err != nil {
			return nil, err
		}
	}
	if err := tw.Close(); err != nil {
		return nil, err
	}
	if err := gz.Close(); err != nil {
		return nil, err
	}
	if password == "" {
		return buf.Bytes(), nil
	}
	return encryptBackup(buf.Bytes(), password)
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
		if err := ValidateSeed(mp.Seed, false); err != nil {
			return restored, skipped, fmt.Errorf("invalid seed for profile %q in backup manifest", mp.Name)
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
		info, _ := f.Info()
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
