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
	addPage("webgl", boolPtr(webgl != "" && !strings.Contains(webgl, "SwiftShader")), webglDetail)
	expectedScreen := profile.ScreenSizeForSeed(p.Seed)
	addPage("screen", boolPtr(str("screen") == expectedScreen),
		fmt.Sprintf("browser %s / expected %s", str("screen"), expectedScreen))
	cores, _ := info["cores"].(float64)
	addPage("cores", boolPtr(cores >= 2), fmt.Sprint(info["cores"]))
	plugins, _ := info["plugins"].(float64)
	addPage("plugins", boolPtr(plugins > 0), fmt.Sprint(info["plugins"]))

	hash1, hasHash1 := info["canvasHash"].(string)
	hash2, hasHash2 := info["canvasHash2"].(string)
	readMs, hasReadMs := info["canvasReadMs"].(float64)
	var canvasOK *bool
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
	readDetail := "readback n/a"
	if hasReadMs {
		readDetail = fmt.Sprintf("readback %.1f ms", readMs)
	}
	addPage("canvas", canvasOK, canvasForm+"; "+readDetail)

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
