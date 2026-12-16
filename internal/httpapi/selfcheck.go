package httpapi

import (
	"fmt"
	"strings"

	"github.com/veltab/veltab/internal/geo"
	"github.com/veltab/veltab/internal/profile"
	"github.com/veltab/veltab/internal/store"
)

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
func buildSelfChecks(info map[string]any, p *store.Profile, detected *geo.Result, probeErr error) []selfCheckItem {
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
	boolPtr := func(b bool) *bool { return &b }
	str := func(key string) string {
		v, _ := info[key].(string)
		return v
	}
	add("timezone", boolPtr(str("tz") == p.Timezone),
		fmt.Sprintf("browser %s / profile %s", str("tz"), p.Timezone))
	add("language", boolPtr(str("lang") == p.Language),
		fmt.Sprintf("browser %s / profile %s", str("lang"), p.Language))
	webdriver, _ := info["webdriver"].(bool)
	add("webdriver", boolPtr(!webdriver), fmt.Sprint(info["webdriver"]))
	platformWant := "Win"
	switch p.Platform {
	case "macos":
		platformWant = "Mac"
	case "linux":
		platformWant = "Linux"
	}
	add("platform", boolPtr(strings.Contains(str("platform"), platformWant)), str("platform"))
	webgl := str("webgl")
	webglDetail := webgl
	if webglDetail == "" {
		webglDetail = "no WebGL renderer reported (WebGL unavailable or debug info blocked)"
	}
	add("webgl", boolPtr(webgl != "" && !strings.Contains(webgl, "SwiftShader")), webglDetail)
	expectedScreen := profile.ScreenSizeForSeed(p.Seed)
	add("screen", boolPtr(str("screen") == expectedScreen),
		fmt.Sprintf("browser %s / expected %s", str("screen"), expectedScreen))
	cores, _ := info["cores"].(float64)
	add("cores", boolPtr(cores >= 2), fmt.Sprint(info["cores"]))
	plugins, _ := info["plugins"].(float64)
	add("plugins", boolPtr(plugins > 0), fmt.Sprint(info["plugins"]))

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
	add("canvas", canvasOK, canvasForm+"; "+readDetail)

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
	add("audio", audioOK,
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
