package httpapi

import (
	"context"
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/veltab/veltab/internal/cdp"
	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

const defaultProbeURL = "https://example.com/"

// selfCheckProbeExpr reads the page values buildSelfChecks inspects.
const selfCheckProbeExpr = `(() => {
		const canvas = document.createElement('canvas');
		const gl = canvas.getContext('webgl');
		const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
		const hashString = (s) => {
			let h = 2166136261;
			for (let i = 0; i < s.length; i++) {
				h ^= s.charCodeAt(i);
				h = Math.imul(h, 16777619) >>> 0;
			}
			return s.length + ':' + h.toString(16);
		};
		const contentCanvasHash = () => {
			const c = document.createElement('canvas');
			c.width = 256; c.height = 128;
			const ctx = c.getContext('2d');
			const grad = ctx.createLinearGradient(0, 0, 256, 128);
			grad.addColorStop(0, '#f00');
			grad.addColorStop(1, '#00f');
			ctx.fillStyle = grad;
			ctx.fillRect(0, 0, 256, 128);
			ctx.fillStyle = '#fff';
			ctx.font = '24px sans-serif';
			ctx.fillText('veltab-canvas', 12, 64);
			return hashString(c.toDataURL());
		};
		let canvasHash = null, canvasHash2 = null, canvasReadMs = null, audioSampleRate = null;
		try { canvasHash = contentCanvasHash(); } catch (e) { canvasHash = null; }
		try { canvasHash2 = contentCanvasHash(); } catch (e) { canvasHash2 = null; }
		try {
			const solid = document.createElement('canvas');
			solid.width = 64; solid.height = 64;
			const sctx = solid.getContext('2d');
			sctx.fillStyle = '#123456';
			sctx.fillRect(0, 0, 64, 64);
			const gradCanvas = document.createElement('canvas');
			gradCanvas.width = 256; gradCanvas.height = 256;
			const gctx = gradCanvas.getContext('2d');
			const grad = gctx.createLinearGradient(0, 0, 256, 256);
			grad.addColorStop(0, '#ffffff');
			grad.addColorStop(1, '#000000');
			gctx.fillStyle = grad;
			gctx.fillRect(0, 0, 256, 256);
			const t0 = performance.now();
			sctx.getImageData(0, 0, 64, 64);
			gctx.getImageData(0, 0, 256, 256);
			canvasReadMs = performance.now() - t0;
		} catch (e) { canvasReadMs = null; }
		try {
			const AC = window.AudioContext || window.webkitAudioContext;
			audioSampleRate = new AC().sampleRate;
		} catch (e) { audioSampleRate = null; }
		const fontsPresent = (() => {
			try {
				const testString = 'mmmmmmmmmmlliWwQq0123456789';
				const generics = ['monospace', 'sans-serif', 'serif'];
				const probeCanvas = document.createElement('canvas');
				const pctx = probeCanvas.getContext('2d');
				const base = {};
				for (const g of generics) {
					pctx.font = '72px ' + g;
					base[g] = pctx.measureText(testString).width;
				}
				const candidates = [
					'Helvetica Neue', 'Menlo', 'Monaco', 'SF Pro Text', 'Avenir',
					'Avenir Next', 'Futura', 'Gill Sans', 'Optima', 'Palatino',
					'American Typewriter', 'Lucida Grande', 'Geneva', 'PingFang SC',
					'Hiragino Sans', 'Segoe UI', 'Calibri', 'Cambria', 'Consolas',
					'Tahoma', 'Microsoft YaHei', 'DejaVu Sans', 'DejaVu Sans Mono',
					'Liberation Sans', 'Liberation Mono', 'Ubuntu', 'Noto Sans',
					'Arial', 'Verdana', 'Georgia', 'Trebuchet MS', 'Times New Roman',
					'Courier New'
				];
				const present = [];
				for (const font of candidates) {
					for (const g of generics) {
						pctx.font = '72px "' + font + '", ' + g;
						if (pctx.measureText(testString).width !== base[g]) {
							present.push(font);
							break;
						}
					}
				}
				return present;
			} catch (e) { return null; }
		})();
		return {
			tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
			lang: navigator.language, langs: navigator.languages,
			webdriver: navigator.webdriver, platform: navigator.platform,
			cores: navigator.hardwareConcurrency,
			screen: screen.width + 'x' + screen.height,
			webgl: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
			webglVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
			ua: navigator.userAgent,
			hasUAData: !!navigator.userAgentData,
			fontsPresent: fontsPresent,
			plugins: navigator.plugins.length,
			canvasHash: canvasHash,
			canvasHash2: canvasHash2,
			canvasReadMs: canvasReadMs,
			audioSampleRate: audioSampleRate,
		};
	})()`

// probeURLFor returns the URL for a temporary self-check probe page:
// the profile's start URL when it is a real http(s) URL, else the default.
func probeURLFor(p *store.Profile) string {
	u, err := url.Parse(p.StartURL)
	if err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != "" {
		return p.StartURL
	}
	return defaultProbeURL
}

// probeTargetOps abstracts the CDP target operations resolveProbeTarget
// needs, so the three states stay unit-testable without a browser.
type probeTargetOps struct {
	list   func(ctx context.Context) ([]cdp.Page, error)
	create func(ctx context.Context, url string) (*cdp.Page, error)
	close  func(ctx context.Context, id string) error
}

// resolveProbeTarget picks the tab the self-check evaluates on.
// An existing http(s) page wins and is never closed. When none exists a
// temporary probe page is created at about:blank; the returned cleanup
// closes exactly that page. cleanup is nil when an existing page was
// picked or when creation failed — only a created probe page has a
// non-nil cleanup, which is how the caller knows the tab is temporary.
//
// The created target is deliberately not opened at the probe URL: under
// Rosetta the created target's initial load cannot be trusted to receive
// document_start content scripts, so its first document misses the
// persona shim. A blank page that is navigated afterwards is the form
// verified to receive the shim; prepareProbePage performs that
// navigation and settles the page before the caller evaluates it.
func resolveProbeTarget(ctx context.Context, ops probeTargetOps, p *store.Profile) (tabID string, cleanup func(), err error) {
	pages, listErr := ops.list(ctx)
	if listErr == nil {
		if page := cdp.PickWebPage(pages); page != nil {
			return page.ID, nil, nil
		}
	}
	page, err := ops.create(ctx, "about:blank")
	if err != nil {
		return "", nil, err
	}
	cleanup = func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = ops.close(closeCtx, page.ID)
	}
	return page.ID, cleanup, nil
}

// probePageOps abstracts the CDP operations prepareProbePage needs on a
// temporary probe target, so the settlement states stay unit-testable
// without a browser.
type probePageOps struct {
	eval     func(string) (any, error)
	navigate func(string) error
	reload   func() error
}

// probeStateExpr evaluates to {ready, plugins, href} in the page.
const probeStateExpr = `({ready: document.readyState, plugins: navigator.plugins.length, href: location.href})`

// probeWindowOutcome is what one bounded polling window observed.
type probeWindowOutcome struct {
	settled  bool   // ready=="complete" and plugins>0
	lastHref string // last successfully parsed href in this window
}

// isProbeHTTPURL reports whether href is a real http(s) location, as
// opposed to about:blank or a chrome-error:// page.
func isProbeHTTPURL(href string) bool {
	return strings.HasPrefix(href, "http://") || strings.HasPrefix(href, "https://")
}

// pollProbeWindow evaluates probeStateExpr on each tick until the page
// settles, resolves to a non-http(s) location, ctx is done, or window
// elapses. Eval errors mean "not ready" and are retried on the next tick.
// loadComplete is set when a window observes a completed http(s) page;
// it accumulates across windows.
func pollProbeWindow(ctx context.Context, ops probePageOps, window, interval time.Duration, loadComplete *bool) (probeWindowOutcome, error) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	timer := time.NewTimer(window)
	defer timer.Stop()

	var out probeWindowOutcome
	for {
		if state, evalErr := ops.eval(probeStateExpr); evalErr == nil {
			if m, ok := state.(map[string]any); ok {
				ready, _ := m["ready"].(string)
				plugins, _ := m["plugins"].(float64)
				href, _ := m["href"].(string)
				// The blank document the target was created with
				// (href "" or about:blank) is complete by
				// definition, but the navigation has not
				// committed yet: it is "not ready", never an
				// error page and never settled — on a native
				// browser its plugin list is even non-empty,
				// which would settle the probe on the wrong
				// document.
				if href != "" && href != "about:blank" {
					out.lastHref = href
					if ready == "complete" && plugins > 0 && isProbeHTTPURL(href) {
						out.settled = true
						return out, nil
					}
					if ready == "complete" && !isProbeHTTPURL(href) {
						// The probe URL did not load (e.g.
						// chrome-error://chromewebdata/). Do
						// not reload: another attempt cannot
						// fix a URL that failed to open.
						return out, fmt.Errorf("probe page resolved to non-http location %q", href)
					}
					if ready == "complete" && isProbeHTTPURL(href) {
						*loadComplete = true
					}
				}
			}
		}
		select {
		case <-ctx.Done():
			return out, ctx.Err()
		case <-timer.C:
			return out, nil
		case <-ticker.C:
		}
	}
}

// prepareProbePage navigates a freshly created (blank) probe target to
// targetURL and waits for the persona shim to settle. The created
// target's first load can miss document_start scripts under Rosetta, so
// an unsettled first window is followed by one reload and a second
// window. window and interval are parameters for tests.
func prepareProbePage(ctx context.Context, ops probePageOps, targetURL string, window, interval time.Duration) error {
	if err := ops.navigate(targetURL); err != nil {
		return fmt.Errorf("probe page navigate: %w", err)
	}

	var loadComplete bool
	first, err := pollProbeWindow(ctx, ops, window, interval, &loadComplete)
	if err != nil {
		return err
	}
	if first.settled {
		return nil
	}

	// A conclusive non-http(s) location was already returned as an
	// error by the poll above. Reaching here means the last observed
	// href was http(s) or nothing conclusive. If a real document
	// committed, reload once to give the shim the second injection
	// opportunity it takes in production. If no document ever
	// committed (the target is still on its initial blank page),
	// reloading would just reload the blank page and could cancel
	// the pending navigation — navigate again instead.
	if first.lastHref != "" {
		if err := ops.reload(); err != nil {
			return fmt.Errorf("probe page reload: %w", err)
		}
	} else if err := ops.navigate(targetURL); err != nil {
		return fmt.Errorf("probe page re-navigate: %w", err)
	}

	second, err := pollProbeWindow(ctx, ops, window, interval, &loadComplete)
	if err != nil {
		return err
	}
	if second.settled {
		return nil
	}
	if loadComplete {
		// The page did reach ready=="complete" on an http(s) URL,
		// but plugins stayed 0 through both the navigation into
		// the live target and the reload — the two injection
		// opportunities production shows the shim takes. A still
		// empty list on a genuinely loaded page is a real persona
		// absence, not a probe problem: proceed so the caller's
		// main evaluation reads it and fails the plugins check
		// honestly instead of masking it as "probe unavailable".
		return nil
	}
	return fmt.Errorf("probe page did not finish loading within %s", window)
}

// selfCheckFontSet extracts the fontsPresent probe result into a set.
// The second return is false when the probe returned no usable list.
func selfCheckFontSet(raw any) (map[string]bool, bool) {
	set := map[string]bool{}
	switch list := raw.(type) {
	case []any:
		for _, item := range list {
			if name, ok := item.(string); ok {
				set[name] = true
			}
		}
		return set, true
	case []string:
		for _, name := range list {
			set[name] = true
		}
		return set, true
	}
	return nil, false
}

// selfCheckItem is one row of the fingerprint selfcheck report.
// Status is "pass", "fail", or "warn" (the check itself could not
// be performed, e.g. the exit-IP probe was unreachable).
type selfCheckItem struct {
	Name   string `json:"name"`
	Status string `json:"status"`
	Detail string `json:"detail"`
}

// buildSelfChecks turns the values probed from the running page
// (see handleSelfCheck) plus the exit-IP detection into the check
// list. It is a pure function so the criteria stay unit-testable.
//
// All page-derived values are read on a real http(s) page — either
// an existing user tab or a temporary probe page (see handleSelfCheck).
// When that page could not be established/loaded/read, pageErr is
// non-nil and every page-derived item degrades to "warn" with the
// detail "probe page unavailable: <err>": the values were never read,
// so none of them may fail the run. The exit-ip/tz-vs-exit section
// is independent of the page and behaves exactly as before.
//
// Criteria (kept in parity with the cloud selfcheck):
//   - timezone:  the browser's resolved timezone equals the
//     profile's configured timezone.
//   - language:  navigator.language equals the profile language.
//   - webdriver: navigator.webdriver is false.
//   - platform:  navigator.platform matches the profile's
//     fingerprint platform (windows by default; macos/linux when
//     the profile selects them).
//   - webgl:     WEBGL_debug_renderer_info reports a non-empty
//     UNMASKED_RENDERER_WEBGL that is not a SwiftShader string.
//     (The renderer is the fingerprint engine's seed-derived GPU
//     persona; an empty value means WebGL itself is unavailable.)
//   - screen:    screen.width x screen.height equals the
//     seed-derived screen size the container was started with.
//   - cores:     navigator.hardwareConcurrency >= 2 (sanity floor
//     only — the value itself is seed-derived persona data).
//   - plugins:   navigator.plugins is non-empty (stock Chrome
//     reports the five built-in PDF plugins).
//   - canvas:    content canvas readback is stable across two
//     fresh canvases and fast (< 1000 ms); a missing hash warns.
//     The detail names the engine form (clearcote seed-noised
//     canvas vs adryfish canvas noise disabled, ADR-0019).
//   - audio:     AudioContext.sampleRate is a standard step (44100
//     or 48000; a seeded persona reports 48000); the render hash is
//     host-identical and never a uniqueness criterion.
//     Missing/zero warns, any other value fails.
//   - exit-ip:   the exit-IP probe returned an address.
//
// Camoucat (Firefox) differences:
//   - webgl:      non-empty, not SwiftShader, and llvmpipe only for a
//     linux persona (the honest host form there).
//   - webgl-config (added): both the WebGL vendor and renderer are
//     non-empty.
//   - screen:     parsed width >= 800 and height >= 600; the value
//     comes from the persona config, not the seed table.
//   - plugins:    always warns: Firefox exposes no persona plugin list.
//   - canvas:     hashes present and readback < 1000 ms; hash equality
//     is not required (linux persona is self-consistent, other
//     personas use per-read randomized readback).
//   - fonts (added, hard assertion): the persona's required font
//     subset is measurable (windows all 12, macos >= 13/15, linux
//     all 10); missing probe data fails.
//   - ua-platform (added): UA contains Firefox/, navigator.platform
//     matches the persona token, and navigator.userAgentData is absent.
//   - tz-vs-exit: the exit IP's IANA timezone equals the profile
//     timezone. Only present when the probe succeeded; a failed
//     probe degrades exit-ip to warn instead of failing the run.
func buildSelfChecks(info map[string]any, p *store.Profile, detected *geo.Result, probeErr, pageErr error) []selfCheckItem {
	var checks []selfCheckItem
	add := func(name string, ok *bool, detail string) {
		status := "warn"
		if ok != nil && *ok {
			status = "pass"
		} else if ok != nil {
			status = "fail"
		}
		checks = append(checks, selfCheckItem{name, status, detail})
	}
	pageUnavailable := pageErr != nil
	pageDetail := ""
	if pageUnavailable {
		pageDetail = fmt.Sprintf("probe page unavailable: %v", pageErr)
	}
	addPage := func(name string, ok *bool, detail string) {
		if pageUnavailable {
			add(name, nil, pageDetail)
			return
		}
		add(name, ok, detail)
	}
	boolPtr := func(b bool) *bool { return &b }
	str := func(key string) string {
		v, _ := info[key].(string)
		return v
	}
	camou := profile.EffectiveEngine(p.Engine) == "camoucat"
	personaPlatform := p.Platform
	if personaPlatform == "" {
		personaPlatform = "windows"
	}
	addPage("timezone", boolPtr(str("tz") == p.Timezone),
		fmt.Sprintf("browser %s / profile %s", str("tz"), p.Timezone))
	addPage("language", boolPtr(str("lang") == p.Language),
		fmt.Sprintf("browser %s / profile %s", str("lang"), p.Language))
	webdriver, _ := info["webdriver"].(bool)
	addPage("webdriver", boolPtr(!webdriver), fmt.Sprint(info["webdriver"]))
	platformWant := "Win"
	switch p.Platform {
	case "macos":
		platformWant = "Mac"
	case "linux":
		platformWant = "Linux"
	}
	addPage("platform", boolPtr(strings.Contains(str("platform"), platformWant)), str("platform"))
	webgl := str("webgl")
	webglDetail := webgl
	if webglDetail == "" {
		webglDetail = "no WebGL renderer reported (WebGL unavailable or debug info blocked)"
	}
	if camou {
		webglOK := webgl != "" && !strings.Contains(webgl, "SwiftShader") &&
			!((personaPlatform == "windows" || personaPlatform == "macos") &&
				strings.Contains(webgl, "llvmpipe"))
		if webglDetail != "" && webgl != "" {
			webglDetail += "; Firefox software rendering (llvmpipe) is the honest host form only for a linux persona"
		}
		addPage("webgl", boolPtr(webglOK), webglDetail)
		vendor := str("webglVendor")
		addPage("webgl-config", boolPtr(vendor != "" && webgl != ""),
			fmt.Sprintf("%s / %s", vendor, webgl))
	} else {
		addPage("webgl", boolPtr(webgl != "" && !strings.Contains(webgl, "SwiftShader")), webglDetail)
	}
	if camou {
		screen := str("screen")
		var w, h int
		_, _ = fmt.Sscanf(screen, "%dx%d", &w, &h)
		addPage("screen", boolPtr(w >= 800 && h >= 600),
			fmt.Sprintf("browser %s / persona-configured screen (camoucat screens come from the persona config, not the seed table)", screen))
	} else {
		expectedScreen := profile.ScreenSizeForSeed(p.Seed)
		addPage("screen", boolPtr(str("screen") == expectedScreen),
			fmt.Sprintf("browser %s / expected %s", str("screen"), expectedScreen))
	}
	cores, _ := info["cores"].(float64)
	addPage("cores", boolPtr(cores >= 2), fmt.Sprint(info["cores"]))
	if camou {
		addPage("plugins", nil,
			"Firefox exposes no persona plugin list; plugin count is not a fingerprint signal on this engine")
	} else {
		plugins, _ := info["plugins"].(float64)
		addPage("plugins", boolPtr(plugins > 0), fmt.Sprint(info["plugins"]))
	}

	hash1, hasHash1 := info["canvasHash"].(string)
	hash2, hasHash2 := info["canvasHash2"].(string)
	readMs, hasReadMs := info["canvasReadMs"].(float64)
	var canvasOK *bool
	readDetail := "readback n/a"
	if hasReadMs {
		readDetail = fmt.Sprintf("readback %.1f ms", readMs)
	}
	if camou {
		hashesOK := hasHash1 && hasHash2 && hash1 != "" && hash2 != ""
		switch {
		case hasReadMs && readMs >= 1000:
			canvasOK = boolPtr(false)
		case hashesOK && hasReadMs:
			canvasOK = boolPtr(true)
		default:
			canvasOK = nil
		}
		canvasForm := "cross-OS persona: per-read randomized readback (RFP form) is the designed behaviour; stability across reads is not expected"
		if p.Platform == "linux" {
			canvasForm = "host-OS persona: canvas readback is self-consistent (same-OS form)"
		}
		addPage("canvas", canvasOK, canvasForm+"; "+readDetail)
	} else {
		switch {
		case hasReadMs && readMs >= 1000:
			canvasOK = boolPtr(false)
		case hasHash1 && hasHash2 && hash1 != "" && hash2 != "":
			canvasOK = boolPtr(hash1 == hash2)
		default:
			canvasOK = nil
		}
		canvasForm := "canvas noise disabled (known form, ADR-0019); readback fast and hash stable"
		if profile.EffectiveEngine(p.Engine) == "clearcote" {
			canvasForm = "content canvas is seed-noised and stable across loads (clearcote)"
		}
		addPage("canvas", canvasOK, canvasForm+"; "+readDetail)
	}

	if camou {
		fontSet, hasFonts := selfCheckFontSet(info["fontsPresent"])
		if !hasFonts {
			addPage("fonts", boolPtr(false),
				"font probe returned no data (a bridge/entrypoint FONTCONFIG_FILE override silently zeroes the font surface)")
		} else {
			var required []string
			minRequired := 0
			switch personaPlatform {
			case "macos":
				required = []string{
					"Helvetica Neue", "Menlo", "Monaco", "SF Pro Text", "Avenir",
					"Avenir Next", "Futura", "Gill Sans", "Optima", "Palatino",
					"American Typewriter", "Lucida Grande", "Geneva", "PingFang SC",
					"Hiragino Sans",
				}
				minRequired = 13
			case "linux":
				required = []string{
					"Palatino", "DejaVu Sans", "DejaVu Sans Mono", "Liberation Sans",
					"Liberation Mono", "Ubuntu", "Noto Sans", "Arial", "Times New Roman",
					"Courier New",
				}
				minRequired = len(required)
			default:
				required = []string{
					"Segoe UI", "Calibri", "Cambria", "Consolas", "Tahoma",
					"Microsoft YaHei", "Arial", "Verdana", "Georgia", "Trebuchet MS",
					"Times New Roman", "Courier New",
				}
				minRequired = len(required)
			}
			missing := []string{}
			present := 0
			for _, font := range required {
				if fontSet[font] {
					present++
				} else {
					missing = append(missing, font)
				}
			}
			addPage("fonts", boolPtr(present >= minRequired),
				fmt.Sprintf("%d/%d persona fonts measurable; missing: %s",
					present, len(required), strings.Join(missing, ", ")))
		}
		ua := str("ua")
		browserPlatform := str("platform")
		hasUAData, _ := info["hasUAData"].(bool)
		uaOK := strings.Contains(ua, "Firefox/") &&
			strings.Contains(browserPlatform, platformWant) && !hasUAData
		addPage("ua-platform", boolPtr(uaOK), ua)
	}

	sampleRate, hasSampleRate := info["audioSampleRate"].(float64)
	var audioOK *bool
	switch {
	case !hasSampleRate || sampleRate == 0:
		audioOK = nil
	case sampleRate == 44100 || sampleRate == 48000:
		audioOK = boolPtr(true)
	default:
		audioOK = boolPtr(false)
	}
	addPage("audio", audioOK,
		"sampleRate follows persona (standard step 44100/48000; seeded persona 48000); audio render hash is host-identical and not a uniqueness signal")

	if probeErr != nil {
		add("exit-ip", nil, probeErr.Error())
		return checks
	}
	add("exit-ip", boolPtr(detected.IP != ""),
		fmt.Sprintf("%s %s %s -> %s", detected.IP, detected.City, detected.Country, detected.Timezone))
	add("tz-vs-exit", boolPtr(detected.Timezone == p.Timezone),
		fmt.Sprintf("exit %s / profile %s", detected.Timezone, p.Timezone))
	return checks
}
