// Package store persists the profile and user registry.
//
// The registry is a JSON document written atomically (temp file +
// rename, mode 0600). The Store interface is the boundary where a
// SQLite/Postgres implementation can replace it without touching
// services.
package store

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

// Profile is one persistent fingerprint browser identity.
type Profile struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Seed     int64  `json:"seed"`
	Timezone string `json:"timezone"`
	Language string `json:"lang"`
	Proxy    string `json:"proxy,omitempty"`
	// CameraPassthrough enables the fake-camera feed: the browser
	// container starts with --use-file-for-fake-video-capture
	// pointing at the Y4M slot the in-container receiver writes
	// (see internal/camera and docs/adr/0013). Delivered to the
	// entrypoint as CAMERA_PASSTHROUGH=1, like Proxy -> PROXY_SERVER.
	CameraPassthrough bool `json:"cameraPassthrough,omitempty"`
	// Platform is the per-profile fingerprint platform
	// (windows/macos/linux), delivered to the entrypoint as
	// FINGERPRINT_PLATFORM. Empty means unspecified: the
	// entrypoint default (windows) applies, which is also how
	// profiles created before this field existed behave.
	Platform string `json:"platform,omitempty"`
	// Engine is the per-profile fingerprint engine
	// (clearcote/adryfish), chosen at creation and pinned for the
	// profile's life. Delivered to the entrypoint as BROWSER_ENGINE.
	// Empty means adryfish, which is also how profiles created
	// before this field existed behave.
	Engine      string   `json:"engine,omitempty"`
	Tags        []string `json:"tags,omitempty"`
	StartURL    string   `json:"startUrl,omitempty"`
	Extensions  []string `json:"extensions,omitempty"`
	VNCPassword string   `json:"vncPassword"`
	CreatedAt   string   `json:"createdAt"`
}

// User is a console account. Role is admin, operator, or viewer.
type User struct {
	Username     string   `json:"username"`
	Role         string   `json:"role"`
	PasswordHash string   `json:"passwordHash"`
	Profiles     []string `json:"profiles"`
}

type registry struct {
	Profiles []*Profile `json:"profiles"`
}

// Store is a concurrency-safe registry backed by files in a directory.
type Store struct {
	mu       sync.Mutex
	dir      string
	profiles []*Profile
	users    []*User
}

// Open loads (or initializes) the registry in dir.
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}
	s := &Store{dir: dir}
	var reg registry
	if err := readJSON(filepath.Join(dir, "registry.json"), &reg); err != nil {
		return nil, err
	}
	s.profiles = reg.Profiles
	if err := readJSON(filepath.Join(dir, "users.json"), &s.users); err != nil {
		return nil, err
	}
	return s, nil
}

func readJSON(path string, out any) error {
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("read %s: %w", path, err)
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("parse %s: %w", path, err)
	}
	return nil
}

func cloneProfile(p *Profile) *Profile {
	if p == nil {
		return nil
	}
	cp := *p
	if p.Tags != nil {
		cp.Tags = append([]string(nil), p.Tags...)
	}
	if p.Extensions != nil {
		cp.Extensions = append([]string(nil), p.Extensions...)
	}
	return &cp
}

func cloneUser(u *User) *User {
	if u == nil {
		return nil
	}
	cp := *u
	if u.Profiles != nil {
		cp.Profiles = append([]string(nil), u.Profiles...)
	}
	return &cp
}

func writeJSONAtomic(path string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return fmt.Errorf("open %s: %w", tmp, err)
	}
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return fmt.Errorf("write %s: %w", tmp, err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return fmt.Errorf("sync %s: %w", tmp, err)
	}
	if err := f.Close(); err != nil {
		return fmt.Errorf("close %s: %w", tmp, err)
	}
	return os.Rename(tmp, path)
}

// Profiles returns a deep-copied snapshot of all profiles.
func (s *Store) Profiles() []*Profile {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*Profile, len(s.profiles))
	for i, p := range s.profiles {
		out[i] = cloneProfile(p)
	}
	return out
}

// ProfileByIDOrName finds a profile by id or exact name, returning a copy.
func (s *Store) ProfileByIDOrName(key string) *Profile {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.profiles {
		if p.ID == key || p.Name == key {
			return cloneProfile(p)
		}
	}
	return nil
}

// AddProfile appends and persists a profile.
func (s *Store) AddProfile(p *Profile) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, existing := range s.profiles {
		if existing.ID == p.ID || existing.Name == p.Name {
			return fmt.Errorf("profile name already exists")
		}
	}
	prev := s.profiles
	s.profiles = append(s.profiles, cloneProfile(p))
	if err := s.saveProfilesLocked(); err != nil {
		s.profiles = prev
		return err
	}
	return nil
}

// UpdateProfile mutates a profile under the store lock and persists it.
// Returns nil, nil if the profile does not exist.
func (s *Store) UpdateProfile(id string, fn func(*Profile) error) (*Profile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, p := range s.profiles {
		if p.ID != id {
			continue
		}
		candidate := cloneProfile(p)
		if err := fn(candidate); err != nil {
			return nil, err
		}
		s.profiles[i] = candidate
		if err := s.saveProfilesLocked(); err != nil {
			s.profiles[i] = p
			return nil, err
		}
		return cloneProfile(candidate), nil
	}
	return nil, nil
}

// RemoveProfile deletes a profile from the registry.
func (s *Store) RemoveProfile(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.profiles
	kept := make([]*Profile, 0, len(s.profiles))
	for _, p := range s.profiles {
		if p.ID != id {
			kept = append(kept, p)
		}
	}
	s.profiles = kept
	if err := s.saveProfilesLocked(); err != nil {
		s.profiles = prev
		return err
	}
	return nil
}

// SaveProfiles persists the current profile list.
func (s *Store) SaveProfiles() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.saveProfilesLocked()
}

func (s *Store) saveProfilesLocked() error {
	return writeJSONAtomic(filepath.Join(s.dir, "registry.json"),
		registry{Profiles: s.profiles})
}

// Users returns deep copies of all console users.
func (s *Store) Users() []*User {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*User, len(s.users))
	for i, u := range s.users {
		out[i] = cloneUser(u)
	}
	return out
}

// UserByName finds a user by username, returning a copy.
func (s *Store) UserByName(name string) *User {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, u := range s.users {
		if u.Username == name {
			return cloneUser(u)
		}
	}
	return nil
}

// UpdateUser mutates a user under the store lock and persists it.
// Returns nil, nil if the user does not exist.
func (s *Store) UpdateUser(username string, fn func(*User) error) (*User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, u := range s.users {
		if u.Username != username {
			continue
		}
		candidate := cloneUser(u)
		if err := fn(candidate); err != nil {
			return nil, err
		}
		s.users[i] = candidate
		if err := writeJSONAtomic(filepath.Join(s.dir, "users.json"), s.users); err != nil {
			s.users[i] = u
			return nil, err
		}
		return cloneUser(candidate), nil
	}
	return nil, nil
}

// SaveUsers replaces and persists the user list.
func (s *Store) SaveUsers(users []*User) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.users
	cloned := make([]*User, len(users))
	for i, u := range users {
		cloned[i] = cloneUser(u)
	}
	s.users = cloned
	if err := writeJSONAtomic(filepath.Join(s.dir, "users.json"), s.users); err != nil {
		s.users = prev
		return err
	}
	return nil
}
