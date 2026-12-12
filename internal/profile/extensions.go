package profile

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"io"
	"path/filepath"
	"strings"

	"github.com/ExporAI/veltab/internal/store"
)

// InstallExtension unpacks an extension zip into the profile volume
// under /data/extensions/<name>. Restart the profile to load it.
func (s *Service) InstallExtension(ctx context.Context, p *store.Profile, name string, zipData []byte) error {
	reader, err := zip.NewReader(bytes.NewReader(zipData), int64(len(zipData)))
	if err != nil {
		return fmt.Errorf("invalid zip: %w", err)
	}
	hasManifest := false
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	for _, file := range reader.File {
		clean := strings.ReplaceAll(filepath.Clean("/"+file.Name), "..", "")
		clean = strings.TrimPrefix(clean, "/")
		if clean == "" || strings.HasSuffix(clean, "/") {
			continue
		}
		if strings.HasSuffix(clean, "manifest.json") {
			hasManifest = true
		}
		rc, err := file.Open()
		if err != nil {
			return err
		}
		data, err := io.ReadAll(rc)
		_ = rc.Close()
		if err != nil {
			return err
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
	for _, existing := range p.Extensions {
		if existing == name {
			return nil
		}
	}
	p.Extensions = append(p.Extensions, name)
	return s.Store.SaveProfiles()
}

// RemoveExtension deletes an installed extension.
func (s *Service) RemoveExtension(ctx context.Context, p *store.Profile, name string) error {
	if _, err := s.EnsureContainer(ctx, p); err == nil {
		_, _ = s.Docker.Exec(ctx, containerName(p.ID),
			[]string{"rm", "-rf", "/data/extensions/" + filepath.Base(name)})
	}
	kept := p.Extensions[:0]
	for _, existing := range p.Extensions {
		if existing != name {
			kept = append(kept, existing)
		}
	}
	p.Extensions = kept
	return s.Store.SaveProfiles()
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
