package profile

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"context"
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

// InstallExtension unpacks an extension zip into the profile volume
// under /data/extensions/<name>. Restart the profile to load it.
func (s *Service) InstallExtension(ctx context.Context, p *store.Profile, name string, zipData []byte) error {
	if !ValidExtensionName(name) {
		return fmt.Errorf("invalid extension name %q", name)
	}
	reader, err := zip.NewReader(bytes.NewReader(zipData), int64(len(zipData)))
	if err != nil {
		return fmt.Errorf("invalid zip: %w", err)
	}
	hasManifest := false
	var totalBytes int64
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, file := range reader.File {
		if strings.Contains(file.Name, "..") {
			return fmt.Errorf("invalid zip entry path %q", file.Name)
		}
		clean := strings.TrimPrefix(filepath.Clean("/"+file.Name), "/")
		if clean == "" || clean == "." || strings.HasSuffix(file.Name, "/") {
			continue
		}
		if strings.HasSuffix(clean, "manifest.json") {
			hasManifest = true
		}
		rc, err := file.Open()
		if err != nil {
			return err
		}
		limited := io.LimitReader(rc, maxExtensionFileBytes+1)
		data, err := io.ReadAll(limited)
		_ = rc.Close()
		if err != nil {
			return err
		}
		if int64(len(data)) > maxExtensionFileBytes {
			return fmt.Errorf("extension file %q exceeds size limit", clean)
		}
		totalBytes += int64(len(data))
		if totalBytes > maxExtensionTotalBytes {
			return fmt.Errorf("extension archive exceeds %d MB uncompressed limit", maxExtensionTotalBytes>>20)
		}
		if err := writeTar(tw, "data/extensions/"+name+"/"+clean, data); err != nil {
			return err
		}
	}
	if err := tw.Close(); err != nil {
		return err
	}
	if !hasManifest {
		return fmt.Errorf("zip does not contain manifest.json")
	}
	if err := s.PutDataTar(ctx, p, buf.Bytes()); err != nil {
		return err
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
		return err
	}
	if updated != nil {
		p.Extensions = updated.Extensions
	}
	return nil
}

// RemoveExtension deletes an installed extension.
func (s *Service) RemoveExtension(ctx context.Context, p *store.Profile, name string) error {
	if !ValidExtensionName(name) {
		return fmt.Errorf("invalid extension name %q", name)
	}
	if _, err := s.EnsureContainer(ctx, p); err == nil {
		_, _ = s.Docker.Exec(ctx, containerName(p.ID),
			[]string{"rm", "-rf", "/data/extensions/" + name})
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
