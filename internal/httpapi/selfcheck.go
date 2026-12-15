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
