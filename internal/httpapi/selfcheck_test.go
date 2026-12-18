package httpapi

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/veltab/veltab/internal/cdp"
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

func checkOf(checks []selfCheckItem, name string) (selfCheckItem, bool) {
	for _, c := range checks {
		if c.Name == name {
			return c, true
		}
	}
	return selfCheckItem{}, false
}

func TestBuildSelfChecksHealthy(t *testing.T) {
	p := selfCheckProfile()
	detected := &geo.Result{IP: "68.148.155.7", City: "Edmonton", Country: "CA", Timezone: "America/Vancouver"}
	checks := buildSelfChecks(healthyInfo(), p, detected, nil, nil)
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
	checks := buildSelfChecks(info, p, detected, nil, nil)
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
	checks := buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "screen"); got != "fail" {
		t.Errorf("screen = %q, want fail for a mismatched resolution", got)
	}
}

func TestBuildSelfChecksGeoProbeFailureWarns(t *testing.T) {
	p := selfCheckProfile()
	checks := buildSelfChecks(healthyInfo(), p, nil, errors.New("probe unreachable"), nil)
	if got := statusOf(checks, "exit-ip"); got != "warn" {
		t.Errorf("exit-ip = %q, want warn", got)
	}
	if got := statusOf(checks, "tz-vs-exit"); got != "" {
		t.Errorf("tz-vs-exit present (%q) despite a failed probe, want absent", got)
	}
}

func TestBuildSelfChecksCanvasAndAudioPass(t *testing.T) {
	p := selfCheckProfile()
	info := healthyInfo()
	info["canvasHash"] = "123:abcd"
	info["canvasHash2"] = "123:abcd"
	info["canvasReadMs"] = float64(2.5)
	info["audioSampleRate"] = float64(48000)
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	checks := buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "canvas"); got != "pass" {
		t.Errorf("canvas = %q, want pass", got)
	}
	if got := statusOf(checks, "audio"); got != "pass" {
		t.Errorf("audio = %q, want pass", got)
	}
	for _, c := range checks {
		if c.Name == "canvas" {
			if !strings.Contains(c.Detail, "canvas noise disabled") ||
				!strings.Contains(c.Detail, "2.5 ms") {
				t.Errorf("canvas detail = %q", c.Detail)
			}
		}
		if c.Name == "audio" {
			if !strings.Contains(c.Detail, "audio render hash is host-identical and not a uniqueness signal") {
				t.Errorf("audio detail = %q", c.Detail)
			}
		}
	}
	p.Engine = "clearcote"
	checks = buildSelfChecks(info, p, detected, nil, nil)
	for _, c := range checks {
		if c.Name == "canvas" && (!strings.Contains(c.Detail, "(clearcote)") ||
			!strings.Contains(c.Detail, "seed-noised")) {
			t.Errorf("clearcote canvas detail = %q", c.Detail)
		}
	}
}

func TestBuildSelfChecksCanvasFails(t *testing.T) {
	p := selfCheckProfile()
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	info := healthyInfo()
	info["canvasHash"] = "123:aaaa"
	info["canvasHash2"] = "123:bbbb"
	info["canvasReadMs"] = float64(1)
	checks := buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "canvas"); got != "fail" {
		t.Errorf("canvas mismatch = %q, want fail", got)
	}
	info = healthyInfo()
	info["canvasHash"] = "123:aaaa"
	info["canvasHash2"] = "123:aaaa"
	info["canvasReadMs"] = float64(1000)
	checks = buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "canvas"); got != "fail" {
		t.Errorf("canvas slow read = %q, want fail", got)
	}
	info = healthyInfo()
	checks = buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "canvas"); got != "warn" {
		t.Errorf("canvas missing hash = %q, want warn", got)
	}
}

func TestBuildSelfChecksAudioFailAndWarn(t *testing.T) {
	p := selfCheckProfile()
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	info := healthyInfo()
	info["audioSampleRate"] = float64(44100)
	checks := buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "audio"); got != "pass" {
		t.Errorf("audio 44100 = %q, want pass", got)
	}
	info["audioSampleRate"] = float64(22050)
	checks = buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "audio"); got != "fail" {
		t.Errorf("audio 22050 = %q, want fail", got)
	}
	delete(info, "audioSampleRate")
	checks = buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "audio"); got != "warn" {
		t.Errorf("audio missing = %q, want warn", got)
	}
	info["audioSampleRate"] = float64(0)
	checks = buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "audio"); got != "warn" {
		t.Errorf("audio zero = %q, want warn", got)
	}
}

func TestBuildSelfChecksSwiftShaderFails(t *testing.T) {
	p := selfCheckProfile()
	info := healthyInfo()
	info["webgl"] = "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)"
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	checks := buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "webgl"); got != "fail" {
		t.Errorf("webgl = %q, want fail for a SwiftShader renderer string", got)
	}
}

func TestResolveProbeTargetExistingWebPage(t *testing.T) {
	blank := cdp.Page{ID: "blank", URL: "about:blank", Type: "page"}
	web := cdp.Page{ID: "web", URL: "https://example.com", Type: "page"}
	createCalled := false
	ops := probeTargetOps{
		list: func(ctx context.Context) ([]cdp.Page, error) {
			return []cdp.Page{blank, web}, nil
		},
		create: func(ctx context.Context, u string) (*cdp.Page, error) {
			createCalled = true
			return &cdp.Page{ID: "probe1"}, nil
		},
		close: func(ctx context.Context, id string) error { return nil },
	}
	tabID, cleanup, err := resolveProbeTarget(context.Background(), ops, selfCheckProfile())
	if err != nil {
		t.Fatalf("resolveProbeTarget: %v", err)
	}
	if tabID != "web" {
		t.Errorf("tabID = %q, want web", tabID)
	}
	if cleanup != nil {
		t.Error("cleanup must be nil for an existing page")
	}
	if createCalled {
		t.Error("create must not be called when a web page exists")
	}
}

func TestResolveProbeTargetCreatesProbe(t *testing.T) {
	var gotURL, closedID string
	ops := probeTargetOps{
		list: func(ctx context.Context) ([]cdp.Page, error) {
			return []cdp.Page{{ID: "blank", URL: "about:blank", Type: "page"}}, nil
		},
		create: func(ctx context.Context, u string) (*cdp.Page, error) {
			gotURL = u
			return &cdp.Page{ID: "probe1"}, nil
		},
		close: func(ctx context.Context, id string) error {
			closedID = id
			return nil
		},
	}

	tabID, cleanup, err := resolveProbeTarget(context.Background(), ops, selfCheckProfile())
	if err != nil {
		t.Fatalf("resolveProbeTarget: %v", err)
	}
	if tabID != "probe1" {
		t.Errorf("tabID = %q, want probe1", tabID)
	}
	if gotURL != "about:blank" {
		t.Errorf("created URL = %q, want about:blank", gotURL)
	}
	if cleanup == nil {
		t.Fatal("cleanup must be non-nil for a created probe")
	}
	cleanup()
	if closedID != "probe1" {
		t.Errorf("cleanup closed %q, want probe1", closedID)
	}

	p := selfCheckProfile()
	p.StartURL = "https://example.org/x"
	gotURL, closedID = "", ""
	tabID, cleanup, err = resolveProbeTarget(context.Background(), ops, p)
	if err != nil {
		t.Fatalf("resolveProbeTarget with start URL: %v", err)
	}
	if tabID != "probe1" {
		t.Errorf("tabID = %q, want probe1", tabID)
	}
	if gotURL != "about:blank" {
		t.Errorf("created URL = %q, want about:blank even with a start URL", gotURL)
	}
	if cleanup == nil {
		t.Fatal("cleanup must be non-nil for a created probe")
	}
	cleanup()
	if closedID != "probe1" {
		t.Errorf("cleanup closed %q, want probe1", closedID)
	}
}

func TestResolveProbeTargetCreateFails(t *testing.T) {
	ops := probeTargetOps{
		list: func(ctx context.Context) ([]cdp.Page, error) {
			return nil, errors.New("list failed")
		},
		create: func(ctx context.Context, u string) (*cdp.Page, error) {
			return nil, errors.New("create failed")
		},
		close: func(ctx context.Context, id string) error { return nil },
	}
	tabID, cleanup, err := resolveProbeTarget(context.Background(), ops, selfCheckProfile())
	if err == nil || !strings.Contains(err.Error(), "create failed") {
		t.Fatalf("err = %v, want create error (failed list must still try create)", err)
	}
	if tabID != "" {
		t.Errorf("tabID = %q, want empty", tabID)
	}
	if cleanup != nil {
		t.Error("cleanup must be nil when create fails")
	}
}

func TestPrepareProbePage(t *testing.T) {
	const target = "https://example.com/"
	const httpsHref = "https://example.com/"

	type probeState struct {
		ready   string
		plugins float64
		href    string
	}
	state := func(s probeState) any {
		return map[string]any{"ready": s.ready, "plugins": s.plugins, "href": s.href}
	}
	loaded := func(plugins float64) any {
		return state(probeState{"complete", plugins, httpsHref})
	}

	t.Run("settles immediately", func(t *testing.T) {
		navTarget, reloads := "", 0
		ops := probePageOps{
			eval:     func(expr string) (any, error) { return loaded(5), nil },
			navigate: func(u string) error { navTarget = u; return nil },
			reload:   func() error { reloads++; return nil },
		}
		if err := prepareProbePage(context.Background(), ops, target, time.Second, 10*time.Millisecond); err != nil {
			t.Fatalf("prepareProbePage: %v", err)
		}
		if navTarget != target {
			t.Errorf("navigate target = %q, want %q", navTarget, target)
		}
		if reloads != 0 {
			t.Errorf("reloads = %d, want 0", reloads)
		}
	})

	t.Run("initial blank document is not an error page", func(t *testing.T) {
		// Before the navigation commits, polls observe the created
		// target's blank document: ready complete, href about:blank,
		// and (emulating a native browser) a non-empty plugin list.
		// That state must neither error nor settle — the probe has
		// to wait for the real document.
		calls, reloads := 0, 0
		ops := probePageOps{
			eval: func(string) (any, error) {
				calls++
				if calls <= 3 {
					return state(probeState{"complete", 5, "about:blank"}), nil
				}
				return loaded(5), nil
			},
			navigate: func(string) error { return nil },
			reload:   func() error { reloads++; return nil },
		}
		if err := prepareProbePage(context.Background(), ops, target, time.Second, 10*time.Millisecond); err != nil {
			t.Fatalf("prepareProbePage: %v", err)
		}
		if calls <= 3 {
			t.Errorf("eval calls = %d, want polling to continue past the blank document", calls)
		}
		if reloads != 0 {
			t.Errorf("reloads = %d, want 0", reloads)
		}
	})

	t.Run("late settle without reload", func(t *testing.T) {
		calls, reloads := 0, 0
		ops := probePageOps{
			eval: func(string) (any, error) {
				calls++
				if calls <= 2 {
					return loaded(0), nil
				}
				return loaded(5), nil
			},
			navigate: func(string) error { return nil },
			reload:   func() error { reloads++; return nil },
		}
		if err := prepareProbePage(context.Background(), ops, target, time.Second, 10*time.Millisecond); err != nil {
			t.Fatalf("prepareProbePage: %v", err)
		}
		if reloads != 0 {
			t.Errorf("reloads = %d, want 0", reloads)
		}
	})

	t.Run("reload recovers", func(t *testing.T) {
		reloaded, reloads := false, 0
		ops := probePageOps{
			eval: func(string) (any, error) {
				if reloaded {
					return loaded(5), nil
				}
				return loaded(0), nil
			},
			navigate: func(string) error { return nil },
			reload: func() error {
				reloads++
				reloaded = true
				return nil
			},
		}
		if err := prepareProbePage(context.Background(), ops, target, 60*time.Millisecond, 10*time.Millisecond); err != nil {
			t.Fatalf("prepareProbePage: %v", err)
		}
		if reloads != 1 {
			t.Errorf("reloads = %d, want 1", reloads)
		}
	})

	t.Run("error page does not reload", func(t *testing.T) {
		reloads := 0
		ops := probePageOps{
			eval: func(string) (any, error) {
				return state(probeState{"complete", 0, "chrome-error://chromewebdata/"}), nil
			},
			navigate: func(string) error { return nil },
			reload:   func() error { reloads++; return nil },
		}
		err := prepareProbePage(context.Background(), ops, target, time.Second, 10*time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), "chrome-error") {
			t.Fatalf("err = %v, want error mentioning chrome-error", err)
		}
		if reloads != 0 {
			t.Errorf("reloads = %d, want 0", reloads)
		}
	})

	t.Run("still zero after reload proceeds", func(t *testing.T) {
		reloads := 0
		ops := probePageOps{
			eval:     func(string) (any, error) { return loaded(0), nil },
			navigate: func(string) error { return nil },
			reload:   func() error { reloads++; return nil },
		}
		if err := prepareProbePage(context.Background(), ops, target, 60*time.Millisecond, 10*time.Millisecond); err != nil {
			t.Fatalf("prepareProbePage: %v", err)
		}
		if reloads != 1 {
			t.Errorf("reloads = %d, want 1", reloads)
		}
	})

	t.Run("load never completes", func(t *testing.T) {
		reloads := 0
		ops := probePageOps{
			eval: func(string) (any, error) {
				return state(probeState{"loading", 0, httpsHref}), nil
			},
			navigate: func(string) error { return nil },
			reload:   func() error { reloads++; return nil },
		}
		err := prepareProbePage(context.Background(), ops, target, 60*time.Millisecond, 10*time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), "did not finish loading") {
			t.Fatalf("err = %v, want a load timeout error", err)
		}
		if reloads != 1 {
			t.Errorf("reloads = %d, want 1", reloads)
		}
	})

	t.Run("navigate error skips polling", func(t *testing.T) {
		evals := 0
		ops := probePageOps{
			eval:     func(string) (any, error) { evals++; return loaded(5), nil },
			navigate: func(string) error { return errors.New("navigate boom") },
			reload:   func() error { return nil },
		}
		err := prepareProbePage(context.Background(), ops, target, time.Second, 10*time.Millisecond)
		if err == nil || !strings.Contains(err.Error(), "navigate boom") {
			t.Fatalf("err = %v, want wrapped navigate error", err)
		}
		if evals != 0 {
			t.Errorf("evals = %d, want 0", evals)
		}
	})

	t.Run("eval errors are tolerated", func(t *testing.T) {
		calls := 0
		ops := probePageOps{
			eval: func(string) (any, error) {
				calls++
				if calls == 1 {
					return nil, errors.New("navigating")
				}
				return loaded(5), nil
			},
			navigate: func(string) error { return nil },
			reload:   func() error { return nil },
		}
		if err := prepareProbePage(context.Background(), ops, target, time.Second, 10*time.Millisecond); err != nil {
			t.Fatalf("prepareProbePage: %v", err)
		}
	})

	t.Run("ctx done", func(t *testing.T) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		ops := probePageOps{
			eval:     func(string) (any, error) { return state(probeState{"loading", 0, httpsHref}), nil },
			navigate: func(string) error { return nil },
			reload:   func() error { return nil },
		}
		if err := prepareProbePage(ctx, ops, target, time.Second, 10*time.Millisecond); !errors.Is(err, context.Canceled) {
			t.Fatalf("err = %v, want context.Canceled", err)
		}
	})
}

func TestBuildSelfChecksProbeFailureWarns(t *testing.T) {
	p := selfCheckProfile()
	detected := &geo.Result{IP: "1.2.3.4", City: "Edmonton", Country: "CA", Timezone: "America/Vancouver"}
	checks := buildSelfChecks(nil, p, detected, nil, errors.New("boom"))
	for _, name := range []string{"timezone", "language", "webdriver", "platform", "webgl", "screen", "cores", "plugins", "canvas", "audio"} {
		c, ok := checkOf(checks, name)
		if !ok {
			t.Fatalf("check %s missing", name)
		}
		if c.Status != "warn" {
			t.Errorf("check %s = %q, want warn", name, c.Status)
		}
		if !strings.Contains(c.Detail, "boom") {
			t.Errorf("check %s detail = %q, want probe page unavailable detail", name, c.Detail)
		}
	}
	if got := statusOf(checks, "exit-ip"); got != "pass" {
		t.Errorf("exit-ip = %q, want pass", got)
	}
	if got := statusOf(checks, "tz-vs-exit"); got != "pass" {
		t.Errorf("tz-vs-exit = %q, want pass", got)
	}
}

func camouProfile(platform string) *store.Profile {
	p := selfCheckProfile()
	p.Engine = "camoucat"
	p.Platform = platform
	return p
}

func camouInfo(platform string) map[string]any {
	info := healthyInfo()
	info["webgl"] = "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11)"
	info["webglVendor"] = "Google Inc."
	info["screen"] = "1920x1080"
	info["ua"] = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
	info["hasUAData"] = false
	info["canvasHash"] = "123:abcd"
	info["canvasHash2"] = "123:abcd"
	info["canvasReadMs"] = float64(5)
	info["audioSampleRate"] = float64(48000)
	switch platform {
	case "macos":
		info["platform"] = "MacIntel"
	case "linux":
		info["platform"] = "Linux x86_64"
	default:
		info["platform"] = "Win32"
	}
	return info
}

func fontsAny(fonts []string) []any {
	list := make([]any, len(fonts))
	for i, f := range fonts {
		list[i] = f
	}
	return list
}

func TestBuildSelfChecksCamoucatFontsWindows(t *testing.T) {
	fonts := []string{
		"Segoe UI", "Calibri", "Cambria", "Consolas", "Tahoma",
		"Microsoft YaHei", "Arial", "Verdana", "Georgia", "Trebuchet MS",
		"Times New Roman", "Courier New",
	}
	p := camouProfile("windows")
	info := camouInfo("windows")
	info["fontsPresent"] = fontsAny(fonts)
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "fonts"); got != "pass" {
		t.Errorf("fonts windows all present = %q, want pass", got)
	}
	info["fontsPresent"] = fontsAny(fonts[:11])
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "fonts"); got != "fail" {
		t.Errorf("fonts windows one missing = %q, want fail", got)
	}
}

func TestBuildSelfChecksCamoucatFontsMacOS(t *testing.T) {
	fonts := []string{
		"Helvetica Neue", "Menlo", "Monaco", "SF Pro Text", "Avenir",
		"Avenir Next", "Futura", "Gill Sans", "Optima", "Palatino",
		"American Typewriter", "Lucida Grande", "Geneva", "PingFang SC",
		"Hiragino Sans",
	}
	p := camouProfile("macos")
	info := camouInfo("macos")
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	info["fontsPresent"] = fontsAny(fonts[:13])
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "fonts"); got != "pass" {
		t.Errorf("fonts macos 13/15 = %q, want pass", got)
	}
	info["fontsPresent"] = fontsAny(fonts[:12])
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "fonts"); got != "fail" {
		t.Errorf("fonts macos 12/15 = %q, want fail", got)
	}
}

func TestBuildSelfChecksCamoucatFontsLinux(t *testing.T) {
	fonts := []string{
		"Palatino", "DejaVu Sans", "DejaVu Sans Mono", "Liberation Sans",
		"Liberation Mono", "Ubuntu", "Noto Sans", "Arial", "Times New Roman",
		"Courier New",
	}
	p := camouProfile("linux")
	info := camouInfo("linux")
	info["fontsPresent"] = fontsAny(fonts)
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "fonts"); got != "pass" {
		t.Errorf("fonts linux all 10 = %q, want pass", got)
	}
}

func TestBuildSelfChecksCamoucatCanvasRandomized(t *testing.T) {
	p := camouProfile("macos")
	info := camouInfo("macos")
	info["canvasHash"] = "123:aaaa"
	info["canvasHash2"] = "123:bbbb"
	info["canvasReadMs"] = float64(5)
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	checks := buildSelfChecks(info, p, detected, nil, nil)
	if got := statusOf(checks, "canvas"); got != "pass" {
		t.Errorf("camoucat macos canvas differing hashes = %q, want pass", got)
	}
	if c, _ := checkOf(checks, "canvas"); !strings.Contains(c.Detail, "cross-OS persona") {
		t.Errorf("camoucat macos canvas detail = %q", c.Detail)
	}
}

func TestBuildSelfChecksCamoucatPluginsWarn(t *testing.T) {
	p := camouProfile("windows")
	info := camouInfo("windows")
	info["plugins"] = float64(0)
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "plugins"); got != "warn" {
		t.Errorf("camoucat plugins = %q, want warn", got)
	}
}

func TestBuildSelfChecksCamoucatUAPlatform(t *testing.T) {
	p := camouProfile("windows")
	info := camouInfo("windows")
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	info["ua"] = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:128.0) Gecko/20100101 Firefox/128.0"
	info["hasUAData"] = false
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "ua-platform"); got != "pass" {
		t.Errorf("Firefox UA without UA-CH = %q, want pass", got)
	}
	info["ua"] = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "ua-platform"); got != "fail" {
		t.Errorf("Chrome UA = %q, want fail", got)
	}
}

func TestBuildSelfChecksCamoucatWebGLllvmpipe(t *testing.T) {
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	info := camouInfo("windows")
	info["webgl"] = "ANGLE (Mesa, llvmpipe (LLVM 15.0.7, 256 bits))"
	win := camouProfile("windows")
	if got := statusOf(buildSelfChecks(info, win, detected, nil, nil), "webgl"); got != "fail" {
		t.Errorf("windows llvmpipe webgl = %q, want fail", got)
	}
	info = camouInfo("linux")
	info["webgl"] = "ANGLE (Mesa, llvmpipe (LLVM 15.0.7, 256 bits))"
	lin := camouProfile("linux")
	if got := statusOf(buildSelfChecks(info, lin, detected, nil, nil), "webgl"); got != "pass" {
		t.Errorf("linux llvmpipe webgl = %q, want pass", got)
	}
}

func TestBuildSelfChecksCamoucatScreenIgnoresSeed(t *testing.T) {
	p := camouProfile("windows")
	p.Seed = 1
	if profile.ScreenSizeForSeed(p.Seed) == "1920x1080" {
		t.Fatal("seed 1 unexpectedly maps to 1920x1080")
	}
	info := camouInfo("windows")
	info["screen"] = "1920x1080"
	detected := &geo.Result{IP: "1.2.3.4", Timezone: "America/Vancouver"}
	if got := statusOf(buildSelfChecks(info, p, detected, nil, nil), "screen"); got != "pass" {
		t.Errorf("camoucat screen = %q, want pass independent of seed table", got)
	}
}
