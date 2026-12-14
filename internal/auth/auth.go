// Package auth implements console sessions, API-key auth, roles,
// and password hashing.
package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/scrypt"
)

// Identity is an authenticated caller.
type Identity struct {
	Username string
	Role     string // admin, operator, viewer
	Profiles []string
	// TakeoverMode is set only for scoped takeover-token
	// identities: "watch" or "control" for one profile.
	TakeoverMode string
	// TakeoverExpires is the takeover token expiry (unix ms).
	TakeoverExpires int64
}

// CanOperate reports whether the identity may mutate profiles.
func (id Identity) CanOperate() bool {
	return id.Role == "admin" || id.Role == "operator"
}

// CanAccess reports whether the identity may see a profile.
func (id Identity) CanAccess(profileID string) bool {
	if id.Role == "admin" {
		return true
	}
	for _, p := range id.Profiles {
		if p == "*" || p == profileID {
			return true
		}
	}
	return false
}

// Service issues and verifies sessions, scoped CDP tokens, and
// cloud control-plane HMAC signatures.
type Service struct {
	secret string
	mu     sync.RWMutex
	apiKey string
	// cloudNodeKey authenticates signed control-plane requests.
	// It doubles as the agent API key (see SetCloudNodeKey).
	cloudNodeKey string
}

// NewService creates an auth service. The session secret derives
// from the admin password and API key, so rotating either
// invalidates all sessions.
func NewService(adminPassword, apiKey string) *Service {
	return &Service{secret: adminPassword + "\x00" + apiKey, apiKey: apiKey}
}

// SetAPIKey replaces the agent API key.
func (s *Service) SetAPIKey(apiKey string) {
	s.mu.Lock()
	s.apiKey = apiKey
	s.mu.Unlock()
}

func (s *Service) getAPIKey() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.apiKey
}

// SetCloudNodeKey configures the Veltab Cloud node key used to
// authenticate signed control-plane requests. The node key also
// becomes the agent API_KEY: the control plane forwards commands
// to the node with it as a Bearer token, so cloud mode owns the
// API key (a conflicting explicit API_KEY is rejected at startup).
func (s *Service) SetCloudNodeKey(nodeKey string) {
	s.mu.Lock()
	s.cloudNodeKey = nodeKey
	if nodeKey != "" {
		s.apiKey = nodeKey
	}
	s.mu.Unlock()
}

func (s *Service) getCloudNodeKey() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cloudNodeKey
}

type sessionPayload struct {
	Username string `json:"u"`
	Ver      string `json:"v,omitempty"`
	Expires  int64  `json:"exp"`
}

// PasswordFingerprint returns a short irreversible tag of a password hash
// so changing a user's password invalidates existing sessions.
func PasswordFingerprint(passHash string) string {
	if passHash == "" {
		return ""
	}
	sum := sha256.Sum256([]byte("veltab-session-ver:" + passHash))
	return hex.EncodeToString(sum[:8])
}

// MakeSession creates a signed, expiring session token.
func (s *Service) MakeSession(username string) string {
	return s.MakeSessionForUser(username, "")
}

// MakeSessionForUser creates a session token bound to the user's current password hash.
func (s *Service) MakeSessionForUser(username, passHash string) string {
	payload, _ := json.Marshal(sessionPayload{
		Username: username,
		Ver:      PasswordFingerprint(passHash),
		Expires:  time.Now().Add(7 * 24 * time.Hour).UnixMilli(),
	})
	encoded := base64.RawURLEncoding.EncodeToString(payload)
	return encoded + "." + s.sign(encoded)
}

func (s *Service) sign(payload string) string {
	mac := hmac.New(sha256.New, []byte(s.secret))
	mac.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// ParseSession verifies a token and returns the username.
func (s *Service) ParseSession(token string) (string, bool) {
	username, _, ok := s.ParseSessionWithVersion(token)
	return username, ok
}

// ParseSessionWithVersion verifies a token and returns username and password fingerprint.
func (s *Service) ParseSessionWithVersion(token string) (string, string, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 2 || subtle.ConstantTimeCompare(
		[]byte(parts[1]), []byte(s.sign(parts[0]))) != 1 {
		return "", "", false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", "", false
	}
	var payload sessionPayload
	if json.Unmarshal(raw, &payload) != nil ||
		payload.Expires < time.Now().UnixMilli() {
		return "", "", false
	}
	return payload.Username, payload.Ver, true
}

type cdpTokenPayload struct {
	ProfileID string `json:"p"`
	Username  string `json:"u"`
	Expires   int64  `json:"exp"`
}

// MakeCDPToken creates a short-lived token scoped strictly to one profile's CDP websocket.
func (s *Service) MakeCDPToken(profileID, username string, ttl time.Duration) string {
	if ttl <= 0 {
		ttl = 15 * time.Minute
	}
	payload, _ := json.Marshal(cdpTokenPayload{
		ProfileID: profileID,
		Username:  username,
		Expires:   time.Now().Add(ttl).UnixMilli(),
	})
	encoded := base64.RawURLEncoding.EncodeToString(payload)
	return "cdp." + encoded + "." + s.sign("cdp:"+encoded)
}

// ParseCDPToken validates a scoped CDP token for expectedProfileID and returns an operator identity.
func (s *Service) ParseCDPToken(token, expectedProfileID string) (Identity, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != "cdp" {
		return Identity{}, false
	}
	if subtle.ConstantTimeCompare([]byte(parts[2]), []byte(s.sign("cdp:"+parts[1]))) != 1 {
		return Identity{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return Identity{}, false
	}
	var payload cdpTokenPayload
	if json.Unmarshal(raw, &payload) != nil ||
		payload.Expires < time.Now().UnixMilli() ||
		payload.ProfileID == "" || payload.ProfileID != expectedProfileID {
		return Identity{}, false
	}
	return Identity{
		Username: payload.Username,
		Role:     "operator",
		Profiles: []string{payload.ProfileID},
	}, true
}

type takeoverTokenPayload struct {
	ProfileID string `json:"p"`
	Username  string `json:"u"`
	Mode      string `json:"m"` // watch | control
	Expires   int64  `json:"exp"`
}

// MakeTakeoverToken creates a short-lived signed token scoped to
// one profile's takeover (KasmVNC) routes in one mode. It replaces
// putting the plaintext VNC password in takeover URLs: the token
// expires, names a single profile, and cannot escalate watch to
// control.
func (s *Service) MakeTakeoverToken(profileID, username, mode string, ttl time.Duration) string {
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	payload, _ := json.Marshal(takeoverTokenPayload{
		ProfileID: profileID,
		Username:  username,
		Mode:      mode,
		Expires:   time.Now().Add(ttl).UnixMilli(),
	})
	encoded := base64.RawURLEncoding.EncodeToString(payload)
	return "takeover." + encoded + "." + s.sign("takeover:"+encoded)
}

// ParseTakeoverToken validates a scoped takeover token for
// expectedProfileID. Watch tokens yield a viewer identity,
// control tokens an operator identity, both limited to the one
// profile.
func (s *Service) ParseTakeoverToken(token, expectedProfileID string) (Identity, bool) {
	parts := strings.Split(token, ".")
	if len(parts) != 3 || parts[0] != "takeover" {
		return Identity{}, false
	}
	if subtle.ConstantTimeCompare([]byte(parts[2]), []byte(s.sign("takeover:"+parts[1]))) != 1 {
		return Identity{}, false
	}
	raw, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return Identity{}, false
	}
	var payload takeoverTokenPayload
	if json.Unmarshal(raw, &payload) != nil ||
		payload.Expires < time.Now().UnixMilli() ||
		payload.ProfileID == "" || payload.ProfileID != expectedProfileID ||
		(payload.Mode != "watch" && payload.Mode != "control") {
		return Identity{}, false
	}
	role := "viewer"
	if payload.Mode == "control" {
		role = "operator"
	}
	return Identity{
		Username:        payload.Username,
		Role:            role,
		Profiles:        []string{payload.ProfileID},
		TakeoverMode:    payload.Mode,
		TakeoverExpires: payload.Expires,
	}, true
}

const cloudSignatureWindow = 5 * time.Minute

// CloudIdentity verifies a signed control-plane request using CloudNodeKey,
// X-Veltab-Timestamp (±5m window), and X-Veltab-Signature (HMAC-SHA256).
// If X-Veltab-Actor is present, it is used as the identity username for lease isolation.
func (s *Service) CloudIdentity(r *http.Request, body []byte) (Identity, bool) {
	cloudKey := s.getCloudNodeKey()
	if cloudKey == "" {
		return Identity{}, false
	}
	authHeader := r.Header.Get("Authorization")
	if !strings.HasPrefix(authHeader, "Bearer ") {
		return Identity{}, false
	}
	bearer := strings.TrimPrefix(authHeader, "Bearer ")
	if subtle.ConstantTimeCompare([]byte(bearer), []byte(cloudKey)) != 1 {
		return Identity{}, false
	}
	tsStr := strings.TrimSpace(r.Header.Get("X-Veltab-Timestamp"))
	sigHex := strings.TrimSpace(r.Header.Get("X-Veltab-Signature"))
	if tsStr == "" || sigHex == "" {
		return Identity{}, false
	}
	tsSec, err := strconv.ParseInt(tsStr, 10, 64)
	if err != nil {
		return Identity{}, false
	}
	delta := time.Since(time.Unix(tsSec, 0))
	if delta < -cloudSignatureWindow || delta > cloudSignatureWindow {
		return Identity{}, false
	}
	pathWithQuery := r.URL.RequestURI()
	mac := hmac.New(sha256.New, []byte(cloudKey))
	mac.Write([]byte(r.Method + "\n" + pathWithQuery + "\n" + tsStr + "\n"))
	mac.Write(body)
	expected := hex.EncodeToString(mac.Sum(nil))
	if subtle.ConstantTimeCompare([]byte(strings.ToLower(sigHex)), []byte(expected)) != 1 {
		return Identity{}, false
	}
	actor := strings.TrimSpace(r.Header.Get("X-Veltab-Actor"))
	if actor == "" {
		actor = "cloud"
	}
	return Identity{Username: actor, Role: "admin", Profiles: []string{"*"}}, true
}

// APIKeyIdentity returns the admin identity for a valid self-hosted API key
// presented as Bearer token or ?key=.
func (s *Service) APIKeyIdentity(r *http.Request) (Identity, bool) {
	candidate := ""
	if auth := r.Header.Get("Authorization"); strings.HasPrefix(auth, "Bearer ") {
		candidate = strings.TrimPrefix(auth, "Bearer ")
	} else {
		candidate = r.URL.Query().Get("key")
	}
	if apiKey := s.getAPIKey(); candidate != "" && apiKey != "" &&
		subtle.ConstantTimeCompare([]byte(candidate), []byte(apiKey)) == 1 {
		return Identity{Username: "api", Role: "admin", Profiles: []string{"*"}}, true
	}
	return Identity{}, false
}

// HashPassword hashes a password with scrypt (salt:hash hex).
func HashPassword(password string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key, err := scrypt.Key([]byte(password), salt, 32768, 8, 1, 64)
	if err != nil {
		return "", err
	}
	return hex.EncodeToString(salt) + ":" + hex.EncodeToString(key), nil
}

// VerifyPassword checks a password against a stored hash.
func VerifyPassword(password, stored string) bool {
	parts := strings.Split(stored, ":")
	if len(parts) != 2 {
		return false
	}
	salt, err1 := hex.DecodeString(parts[0])
	expected, err2 := hex.DecodeString(parts[1])
	if err1 != nil || err2 != nil {
		return false
	}
	key, err := scrypt.Key([]byte(password), salt, 32768, 8, 1, 64)
	return err == nil && subtle.ConstantTimeCompare(key, expected) == 1
}

// Kasm user names inside the browser container (see
// image/browser/entrypoint.sh): one KasmVNC server, two users —
// control has read+write, watch is read-only server-side.
const (
	KasmControlUser = "veltab"
	KasmWatchUser   = "veltab-view"
)

// KasmWatchPassword derives the read-only Kasm user's password
// from the profile's control password. The browser entrypoint
// derives it identically (sha256 hex of "veltab-watch-v1:"+control,
// first 32 chars), so the gateway can inject Basic Auth for either
// mode without storing a second secret or putting either password
// in a URL.
func KasmWatchPassword(controlPassword string) string {
	sum := sha256.Sum256([]byte("veltab-watch-v1:" + controlPassword))
	return hex.EncodeToString(sum[:])[:32]
}

// RandomToken returns a URL-safe random token.
func RandomToken(bytes int) string {
	buf := make([]byte, bytes)
	_, _ = rand.Read(buf)
	return base64.RawURLEncoding.EncodeToString(buf)
}

// RandomID returns a short hex identifier.
func RandomID() string {
	buf := make([]byte, 4)
	_, _ = rand.Read(buf)
	return hex.EncodeToString(buf)
}
