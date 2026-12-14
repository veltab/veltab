package profile

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/veltab/veltab/internal/store"
)

const (
	maxExtensionTotalBytes = 64 << 20
	maxExtensionFileBytes  = 16 << 20
)

var validExtensionName = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

// ValidExtensionName reports whether name is safe for an extension directory.
func ValidExtensionName(name string) bool {
	return validExtensionName.MatchString(name)
}

// extensionNameFromManifest derives the install directory name on
// the server from the extension manifest's name field. Localized
// names (__MSG_...__) and unusable names fall back to a content
// hash so reinstalling the same zip updates in place.
func extensionNameFromManifest(manifestName string, zipData []byte) string {
	name := strings.ToLower(strings.TrimSpace(manifestName))
	if !strings.HasPrefix(name, "__msg_") {
		var b strings.Builder
		lastDash := true // also trims leading separators
		for _, r := range name {
			if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '_' {
				b.WriteRune(r)
				lastDash = false
			} else if !lastDash {
				b.WriteByte('-')
				lastDash = true
			}
		}
		slug := strings.Trim(b.String(), "-_")
		if len(slug) > 48 {
			slug = strings.Trim(slug[:48], "-_")
		}
		if len(slug) >= 2 && ValidExtensionName(slug) {
			return slug
		}
	}
	sum := sha256.Sum256(zipData)
	return "ext-" + hex.EncodeToString(sum[:4])
}

// InstallExtension unpacks an extension zip into the profile volume
// under /data/extensions/<name>, where name is derived server-side
// from the manifest (clients never choose it). A wrapping folder
// around manifest.json is stripped. Restart the profile to load it.
// Returns the installed extension name.
func (s *Service) InstallExtension(ctx context.Context, p *store.Profile, zipData []byte) (string, error) {
	reader, err := zip.NewReader(bytes.NewReader(zipData), int64(len(zipData)))
	if err != nil {
		return "", fmt.Errorf("invalid zip: %w", err)
	}
	// Locate the shallowest manifest.json; its directory is the
	// extension root inside the zip.
	manifestDir := ""
	manifestName := ""
	found := false
	for _, file := range reader.File {
		if strings.Contains(file.Name, "..") {
			return "", fmt.Errorf("invalid zip entry path %q", file.Name)
		}
		clean := strings.TrimPrefix(filepath.Clean("/"+file.Name), "/")
		if clean != "manifest.json" && !strings.HasSuffix(clean, "/manifest.json") {
			continue
		}
		dir := strings.TrimSuffix(clean, "manifest.json")
		if found && len(dir) >= len(manifestDir) {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			return "", err
		}
		data, err := io.ReadAll(io.LimitReader(rc, maxExtensionFileBytes+1))
		_ = rc.Close()
		if err != nil {
			return "", err
		}
		var manifest struct {
			Name string `json:"name"`
		}
		_ = json.Unmarshal(data, &manifest)
		manifestDir, manifestName, found = dir, manifest.Name, true
	}
	if !found {
		return "", fmt.Errorf("zip does not contain manifest.json")
	}
	name := extensionNameFromManifest(manifestName, zipData)

	var totalBytes int64
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, file := range reader.File {
		clean := strings.TrimPrefix(filepath.Clean("/"+file.Name), "/")
		if clean == "" || clean == "." || strings.HasSuffix(file.Name, "/") {
			continue
		}
		if manifestDir != "" {
			if !strings.HasPrefix(clean, manifestDir) {
				continue // outside the extension root
			}
			clean = strings.TrimPrefix(clean, manifestDir)
			if clean == "" {
				continue
			}
		}
		rc, err := file.Open()
		if err != nil {
			return "", err
		}
		data, err := io.ReadAll(io.LimitReader(rc, maxExtensionFileBytes+1))
		_ = rc.Close()
		if err != nil {
			return "", err
		}
		if int64(len(data)) > maxExtensionFileBytes {
			return "", fmt.Errorf("extension file %q exceeds size limit", clean)
		}
		totalBytes += int64(len(data))
		if totalBytes > maxExtensionTotalBytes {
			return "", fmt.Errorf("extension archive exceeds %d MB uncompressed limit", maxExtensionTotalBytes>>20)
		}
		if err := writeTar(tw, "data/extensions/"+name+"/"+clean, data); err != nil {
			return "", err
		}
	}
	if err := tw.Close(); err != nil {
		return "", err
	}
	if err := s.PutDataTar(ctx, p, buf.Bytes()); err != nil {
		return "", err
	}
	updated, err := s.Store.UpdateProfile(p.ID, func(cur *store.Profile) error {
		for _, existing := range cur.Extensions {
			if existing == name {
				return nil
			}
		}
		cur.Extensions = append(cur.Extensions, name)
		return nil
	})
	if err != nil {
		return "", err
	}
	if updated != nil {
		p.Extensions = updated.Extensions
	}
	return name, nil
}

// RemoveExtension deletes an installed extension.
func (s *Service) RemoveExtension(ctx context.Context, p *store.Profile, name string) error {
	if !ValidExtensionName(name) {
		return fmt.Errorf("invalid extension name %q", name)
	}
	if info, err := s.Docker.Inspect(ctx, containerName(p.ID)); err == nil && info != nil {
		if info.State.Running {
			if _, err := s.Docker.Exec(ctx, containerName(p.ID),
				[]string{"rm", "-rf", "/data/extensions/" + name}); err != nil {
				return fmt.Errorf("remove extension from container: %w", err)
			}
		} else {
			if err := s.Docker.Start(ctx, containerName(p.ID)); err != nil {
				return fmt.Errorf("start container to remove extension: %w", err)
			}
			_, execErr := s.Docker.Exec(ctx, containerName(p.ID),
				[]string{"rm", "-rf", "/data/extensions/" + name})
			_ = s.Docker.Stop(ctx, containerName(p.ID))
			if execErr != nil {
				return fmt.Errorf("remove extension from container: %w", execErr)
			}
		}
	}
	updated, err := s.Store.UpdateProfile(p.ID, func(cur *store.Profile) error {
		kept := make([]string, 0, len(cur.Extensions))
		for _, existing := range cur.Extensions {
			if existing != name {
				kept = append(kept, existing)
			}
		}
		cur.Extensions = kept
		return nil
	})
	if err != nil {
		return err
	}
	if updated != nil {
		p.Extensions = updated.Extensions
	}
	return nil
}

// StageUpload writes a file into /data/uploads for file inputs.
func (s *Service) StageUpload(ctx context.Context, p *store.Profile, name string, data []byte) error {
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, "/\\") {
		return fmt.Errorf("invalid upload filename %q", name)
	}
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	if err := writeTar(tw, "data/uploads/"+name, data); err != nil {
		return err
	}
	if err := tw.Close(); err != nil {
		return err
	}
	return s.PutDataTar(ctx, p, buf.Bytes())
}
