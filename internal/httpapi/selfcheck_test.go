package httpapi

import (
	"errors"
	"testing"

	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

func selfCheckProfile() *store.Profile {
	// Seed 0 maps to the first entry of the seed screen table.
	return &store.Profile{
		ID:       "p1",
		Name:     "test",
		Seed:     0,
		Timezone: "America/Vancouver",
		Language: "en-US",
	}
}

func healthyInfo() map[string]any {
	return map[string]any{
		"tz":        "America/Vancouver",
		"lang":      "en-US",
		"webdriver": false,
		"platform":  "Win32",
		"webgl":     "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)",
		"screen":    profile.ScreenSizeForSeed(0),
		"cores":     float64(16),
		"plugins":   float64(5),
	}
}

func statusOf(checks []selfCheckItem, name string) string {
	for _, c := range checks {
		if c.Name == name {
			return c.Status
		}
	}
	return ""
}

func TestBuildSelfChecksHealthy(t *testing.T) {
	p := selfCheckProfile()
	detected := &geo.Result{IP: "68.148.155.7", City: "Edmonton", Country: "CA", Timezone: "America/Vancouver"}
	checks := buildSelfChecks(healthyInfo(), p, detected, nil)
	for _, name := range []string{"timezone", "language", "webdriver", "platform", "webgl", "screen", "cores", "plugins", "exit-ip", "tz-vs-exit"} {
		if got := statusOf(checks, name); got != "pass" {
			t.Errorf("check %s = %q, want pass", name, got)
		}
	}
}

// The three failures from the 2026-12-15 production screenshot:
// WebGL unavailable (null renderer), an empty plugin list, and an
// exit timezone that differs from the profile timezone.
func TestBuildSelfChecksScreenshotFailures(t *testing.T) {
	p := selfCheckProfile()
	info := healthyInfo()
	info["webgl"] = nil
	info["plugins"] = float64(0)
	detected := &geo.Result{IP: "68.148.155.7", City: "Edmonton", Country: "CA", Timezone: "America/Edmonton"}
	checks := buildSelfChecks(info, p, detected, nil)
	if got := statusOf(checks, "webgl"); got != "fail" {
		t.Errorf("webgl = %q, want fail", got)
	}
	for _, c := range checks {
		if c.Name == "webgl" && c.Detail == "" {
			t.Error("webgl fail must carry the explanatory detail, not an empty string")
		}
	}
	if got := statusOf(checks, "plugins"); got != "fail" {
		t.Errorf("plugins = %q, want fail", got)
	}
	if got := statusOf(checks, "tz-vs-exit"); got != "fail" {
		t.Errorf("tz-vs-exit = %q, want fail", got)
	}
	// The browser timezone itself matched the profile, so the
	// timezone check still passes: tz-vs-exit is a distinct signal.
	if got := statusOf(checks, "timezone"); got != "pass" {
		t.Errorf("timezone = %q, want pass", got)
	}
}

func TestBuildSelfChecksScreenIsCompared(t *testing.T) {
	p := selfCheckProfile()
	info := healthyInfo()
	info["screen"] = "1024x768"
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	checks := buildSelfChecks(info, p, detected, nil)
	if got := statusOf(checks, "screen"); got != "fail" {
		t.Errorf("screen = %q, want fail for a mismatched resolution", got)
	}
}

func TestBuildSelfChecksProbeFailureWarns(t *testing.T) {
	p := selfCheckProfile()
	checks := buildSelfChecks(healthyInfo(), p, nil, errors.New("probe unreachable"))
	if got := statusOf(checks, "exit-ip"); got != "warn" {
		t.Errorf("exit-ip = %q, want warn", got)
	}
	if got := statusOf(checks, "tz-vs-exit"); got != "" {
		t.Errorf("tz-vs-exit present (%q) despite a failed probe, want absent", got)
	}
}

func TestBuildSelfChecksSwiftShaderFails(t *testing.T) {
	p := selfCheckProfile()
	info := healthyInfo()
	info["webgl"] = "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)"
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	checks := buildSelfChecks(info, p, detected, nil)
	if got := statusOf(checks, "webgl"); got != "fail" {
		t.Errorf("webgl = %q, want fail for a SwiftShader renderer string", got)
	}
}
