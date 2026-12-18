package profile

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	// Embed the IANA database so timezone validation works even
	// when the host has no tzdata installed.
	_ "time/tzdata"

	"github.com/veltab/veltab/internal/contract"
)

// Seed bounds come from the shared contract
// (packages/contract/contract.json). An absent seed at creation
// means "assign a random seed"; an explicit seed must be in range.
const (
	MinSeed = contract.SeedMin
	MaxSeed = contract.SeedMax
)

// ValidateSeed reports whether seed is a usable fingerprint seed.
// Zero is allowed only as the "random" sentinel when allowZero.
func ValidateSeed(seed int64, allowZero bool) error {
	if seed == 0 && allowZero {
		return nil
	}
	if seed < MinSeed || seed > MaxSeed {
		return fmt.Errorf("seed must be in [%d, %d)", MinSeed, int64(MaxSeed)+1)
	}
	return nil
}

// ScreenSizeForSeed returns the "WxH" screen size the browser
// container for this seed runs at (screenForSeed without the X
// depth suffix), for comparison against the page's
// screen.width/screen.height in the fingerprint selfcheck.
func ScreenSizeForSeed(seed int64) string {
	s := screenForSeed(seed)
	if i := strings.LastIndex(s, "x"); i > 0 {
		return s[:i]
	}
	return s
}

// screenForSeed picks a screen size for any seed value, including
// out-of-range seeds from old backups, without panicking.
func screenForSeed(seed int64) string {
	n := int64(len(screens))
	idx := seed % n
	if idx < 0 {
		idx += n
	}
	return screens[idx]
}

var languageTag = regexp.MustCompile(`^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$`)

// NormalizeLanguage validates a BCP 47 language tag and returns its
// canonical casing (en-us -> en-US, zh_hans -> zh-Hans). The
// sentinel "auto" passes through unchanged.
func NormalizeLanguage(value string) (string, error) {
	value = strings.TrimSpace(strings.ReplaceAll(value, "_", "-"))
	if value == "auto" {
		return value, nil
	}
	if !languageTag.MatchString(value) {
		return "", fmt.Errorf("invalid language %q (want a BCP 47 tag like en-US)", value)
	}
	parts := strings.Split(value, "-")
	parts[0] = strings.ToLower(parts[0])
	for i, part := range parts[1:] {
		switch {
		case len(part) == 2: // region
			parts[i+1] = strings.ToUpper(part)
		case len(part) == 4: // script
			parts[i+1] = strings.ToUpper(part[:1]) + strings.ToLower(part[1:])
		default:
			parts[i+1] = strings.ToLower(part)
		}
	}
	return strings.Join(parts, "-"), nil
}

// NormalizeTimezone validates an IANA timezone name and returns its
// canonical casing (america/new_york -> America/New_York). The
// sentinel "auto" passes through unchanged.
func NormalizeTimezone(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "auto" {
		return value, nil
	}
	if value == "" {
		return "", fmt.Errorf("timezone is required (want an IANA name like America/New_York)")
	}
	switch strings.ToLower(value) {
	case "utc", "etc/utc", "gmt", "etc/gmt", "zulu", "etc/zulu":
		return "UTC", nil
	}
	candidate := strings.ReplaceAll(value, " ", "_")
	if _, err := time.LoadLocation(candidate); err == nil && candidate != "Local" {
		return candidate, nil
	}
	// Retry with canonical casing per path segment.
	segments := strings.Split(candidate, "/")
	for i, segment := range segments {
		segments[i] = titleSegment(segment)
	}
	canonical := strings.Join(segments, "/")
	if _, err := time.LoadLocation(canonical); err == nil && canonical != "Local" {
		return canonical, nil
	}
	return "", fmt.Errorf("invalid timezone %q (want an IANA name like America/New_York)", value)
}

func titleSegment(segment string) string {
	var b strings.Builder
	wordStart := true
	for _, r := range segment {
		if r == '_' || r == '-' || r == '+' {
			b.WriteRune(r)
			wordStart = true
			continue
		}
		if wordStart {
			b.WriteRune(unicode.ToUpper(r))
			wordStart = false
		} else {
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}

// ValidateStartURL checks a profile start URL: empty, about:blank,
// or an absolute http/https URL with a host. Returns the
// normalized URL (lowercase scheme and host).
func ValidateStartURL(value string) (string, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return "", nil
	}
	if strings.EqualFold(value, "about:blank") {
		return "about:blank", nil
	}
	for _, r := range value {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return "", fmt.Errorf("invalid startUrl %q", value)
		}
	}
	parsed, err := url.Parse(value)
	if err != nil {
		return "", fmt.Errorf("invalid startUrl %q: %w", value, err)
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", fmt.Errorf("startUrl must use http, https, or about:blank")
	}
	if parsed.Host == "" {
		return "", fmt.Errorf("startUrl must include a host")
	}
	parsed.Scheme = scheme
	parsed.Host = strings.ToLower(parsed.Host)
	return parsed.String(), nil
}

const (
	maxTags      = 20
	maxTagLength = 32
	maxNameRunes = 64
)

// NormalizeTags trims, deduplicates (case-insensitively), and
// bounds a tag list.
func NormalizeTags(tags []string) ([]string, error) {
	seen := map[string]bool{}
	out := []string{}
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		if tag == "" {
			continue
		}
		if utf8.RuneCountInString(tag) > maxTagLength {
			return nil, fmt.Errorf("tag %q exceeds %d characters", tag, maxTagLength)
		}
		if strings.Contains(tag, ",") {
			return nil, fmt.Errorf("tag %q must not contain a comma", tag)
		}
		for _, r := range tag {
			if unicode.IsControl(r) {
				return nil, fmt.Errorf("tag %q contains control characters", tag)
			}
		}
		key := strings.ToLower(tag)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, tag)
	}
	if len(out) > maxTags {
		return nil, fmt.Errorf("at most %d tags are allowed", maxTags)
	}
	return out, nil
}

// ValidateName checks a profile display name.
func ValidateName(name string) (string, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", fmt.Errorf("name is required")
	}
	if utf8.RuneCountInString(name) > maxNameRunes {
		return "", fmt.Errorf("name exceeds %d characters", maxNameRunes)
	}
	for _, r := range name {
		if unicode.IsControl(r) {
			return "", fmt.Errorf("name contains control characters")
		}
	}
	return name, nil
}

// ValidatePlatform checks a fingerprint platform value. Empty is
// allowed and means "unspecified" (the containerEnv delivery falls
// back to windows, matching the browser entrypoint default).
// Non-empty values must be one of windows, macos, or linux — the
// values the entrypoint passes to --fingerprint-platform.
func ValidatePlatform(platform string) error {
	switch platform {
	case "", "windows", "macos", "linux":
		return nil
	default:
		return fmt.Errorf("platform must be one of windows, macos, linux")
	}
}

// ValidateEngine checks a fingerprint engine value. Empty is
// allowed and means adryfish (the pre-field behaviour). Non-empty
// values must be one of clearcote, adryfish, or camoucat.
func ValidateEngine(engine string) error {
	switch engine {
	case "", "clearcote", "adryfish", "camoucat":
		return nil
	default:
		return fmt.Errorf("engine must be one of clearcote, adryfish, camoucat")
	}
}

// IsMaskedProxy reports whether proxy is the redacted form returned
// by Public (credentials replaced with ***). Accepting it back
// would silently destroy the stored credentials.
func IsMaskedProxy(proxy string) bool {
	return strings.Contains(proxy, "***@") || strings.Contains(proxy, "***:")
}
