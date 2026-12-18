package profile

import "testing"

func TestValidateSeed(t *testing.T) {
	for _, seed := range []int64{1, 42, MaxSeed} {
		if err := ValidateSeed(seed, false); err != nil {
			t.Errorf("seed %d rejected: %v", seed, err)
		}
	}
	for _, seed := range []int64{-1, -2147483648, MaxSeed + 1, 1 << 40} {
		if err := ValidateSeed(seed, true); err == nil {
			t.Errorf("seed %d accepted", seed)
		}
	}
	if err := ValidateSeed(0, true); err != nil {
		t.Errorf("zero sentinel rejected: %v", err)
	}
	if err := ValidateSeed(0, false); err == nil {
		t.Error("zero accepted without sentinel")
	}
}

func TestValidatePlatform(t *testing.T) {
	for _, in := range []string{"", "windows", "macos", "linux"} {
		if err := ValidatePlatform(in); err != nil {
			t.Errorf("ValidatePlatform(%q) rejected: %v", in, err)
		}
	}
	for _, in := range []string{"Windows", "MACOS", "solaris", "win", "darwin"} {
		if err := ValidatePlatform(in); err == nil {
			t.Errorf("ValidatePlatform(%q) accepted", in)
		}
	}
}

func TestValidateEngine(t *testing.T) {
	for _, in := range []string{"", "clearcote", "adryfish", "camoucat"} {
		if err := ValidateEngine(in); err != nil {
			t.Errorf("ValidateEngine(%q) rejected: %v", in, err)
		}
	}
	for _, in := range []string{"Clearcote", "ADRYFISH", "clearcoat", "adry", "chrome"} {
		if err := ValidateEngine(in); err == nil {
			t.Errorf("ValidateEngine(%q) accepted", in)
		}
	}
}

func TestScreenForSeedNeverPanics(t *testing.T) {
	for _, seed := range []int64{-100, -1, 0, 1, MaxSeed, 1 << 40} {
		if screenForSeed(seed) == "" {
			t.Errorf("seed %d: empty screen", seed)
		}
	}
}

func TestNormalizeTimezone(t *testing.T) {
	cases := map[string]string{
		"America/New_York":       "America/New_York",
		"america/new_york":       "America/New_York",
		"Asia/Shanghai":          "Asia/Shanghai",
		"asia/shanghai":          "Asia/Shanghai",
		"UTC":                    "UTC",
		"etc/utc":                "UTC",
		"auto":                   "auto",
		" Europe/London ":        "Europe/London",
		"America/Port-au-Prince": "America/Port-au-Prince",
	}
	for in, want := range cases {
		got, err := NormalizeTimezone(in)
		if err != nil || got != want {
			t.Errorf("NormalizeTimezone(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"", "Mars/Olympus", "UTC+8", "Local", "not a zone"} {
		if _, err := NormalizeTimezone(in); err == nil {
			t.Errorf("NormalizeTimezone(%q) accepted", in)
		}
	}
}

func TestNormalizeLanguage(t *testing.T) {
	cases := map[string]string{
		"en-US":   "en-US",
		"en-us":   "en-US",
		"zh_CN":   "zh-CN",
		"zh-hans": "zh-Hans",
		"ja":      "ja",
		"pt-br":   "pt-BR",
		"auto":    "auto",
	}
	for in, want := range cases {
		got, err := NormalizeLanguage(in)
		if err != nil || got != want {
			t.Errorf("NormalizeLanguage(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"", "e", "en_US_POSIX!", "123", "-en"} {
		if _, err := NormalizeLanguage(in); err == nil {
			t.Errorf("NormalizeLanguage(%q) accepted", in)
		}
	}
}

func TestValidateStartURL(t *testing.T) {
	cases := map[string]string{
		"":                      "",
		"about:blank":           "about:blank",
		"ABOUT:BLANK":           "about:blank",
		"https://Example.COM/x": "https://example.com/x",
		"http://example.com":    "http://example.com",
	}
	for in, want := range cases {
		got, err := ValidateStartURL(in)
		if err != nil || got != want {
			t.Errorf("ValidateStartURL(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{
		"javascript:alert(1)", "data:text/html,x", "file:///etc/passwd",
		"//example.com", "example.com", "https://", "ftp://example.com",
	} {
		if _, err := ValidateStartURL(in); err == nil {
			t.Errorf("ValidateStartURL(%q) accepted", in)
		}
	}
}

func TestNormalizeTags(t *testing.T) {
	got, err := NormalizeTags([]string{" Shop ", "shop", "US", "", "us"})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "Shop" || got[1] != "US" {
		t.Fatalf("tags = %v", got)
	}
	many := make([]string, 21)
	for i := range many {
		many[i] = string(rune('a'+i)) + "-tag"
	}
	if _, err := NormalizeTags(many); err == nil {
		t.Error("21 tags accepted")
	}
	if _, err := NormalizeTags([]string{"a,b"}); err == nil {
		t.Error("comma tag accepted")
	}
}

func TestIsMaskedProxy(t *testing.T) {
	if !IsMaskedProxy("socks5://***@proxy.example.com:1080") {
		t.Error("masked proxy not detected")
	}
	if IsMaskedProxy("socks5://user:pass@proxy.example.com:1080") {
		t.Error("real proxy flagged as masked")
	}
}

func TestExtensionNameFromManifest(t *testing.T) {
	zipData := []byte("fake zip bytes")
	if got := extensionNameFromManifest("uBlock Origin", zipData); got != "ublock-origin" {
		t.Errorf("name = %q", got)
	}
	if got := extensionNameFromManifest("__MSG_appName__", zipData); got[:4] != "ext-" {
		t.Errorf("localized name fallback = %q", got)
	}
	if got := extensionNameFromManifest("", zipData); got[:4] != "ext-" {
		t.Errorf("empty name fallback = %q", got)
	}
	// Same zip reinstalls to the same directory.
	if extensionNameFromManifest("", zipData) != extensionNameFromManifest("", zipData) {
		t.Error("hash fallback not deterministic")
	}
}
