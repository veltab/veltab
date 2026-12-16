package profile

import (
	"strings"
	"testing"
)

func TestGPUPersonaForDeterministic(t *testing.T) {
	for _, platform := range []string{"windows", "linux", "macos", "", "solaris"} {
		for _, seed := range []int64{1, 42, 2147483647, -7} {
			first := GPUPersonaFor(seed, platform)
			second := GPUPersonaFor(seed, platform)
			if first != second {
				t.Errorf("GPUPersonaFor(%d, %q) not deterministic: %+v != %+v",
					seed, platform, first, second)
			}
			if first.Vendor == "" || first.Renderer == "" {
				t.Errorf("GPUPersonaFor(%d, %q) returned empty fields: %+v",
					seed, platform, first)
			}
		}
	}
}

func TestGPUPersonaForDistribution(t *testing.T) {
	platforms := []struct {
		name      string
		platform  string
		wantMin   int
		container string
	}{
		{"windows", "windows", 3, "Direct3D11"},
		{"linux", "linux", 3, "OpenGL"},
		{"macos", "macos", 1, "Metal"},
	}
	for _, tc := range platforms {
		seen := map[string]bool{}
		for seed := int64(1); seed <= 200; seed++ {
			persona := GPUPersonaFor(seed, tc.platform)
			seen[persona.Renderer] = true
			if !strings.Contains(persona.Renderer, tc.container) {
				t.Errorf("%s seed %d renderer %q missing %q",
					tc.name, seed, persona.Renderer, tc.container)
			}
		}
		if len(seen) < tc.wantMin {
			t.Errorf("%s distinct renderers = %d, want >= %d",
				tc.name, len(seen), tc.wantMin)
		}
	}
}

func TestGPUPoolsBackendCoherence(t *testing.T) {
	for _, persona := range gpuPools["windows"] {
		if !strings.Contains(persona.Renderer, "Direct3D11") ||
			strings.Contains(persona.Renderer, "OpenGL") {
			t.Errorf("windows renderer incoherent: %q", persona.Renderer)
		}
	}
	for _, persona := range gpuPools["linux"] {
		if !strings.Contains(persona.Renderer, "OpenGL") ||
			strings.Contains(persona.Renderer, "Direct3D11") {
			t.Errorf("linux renderer incoherent: %q", persona.Renderer)
		}
	}
	for _, persona := range gpuPools["macos"] {
		if !strings.Contains(persona.Renderer, "Metal") {
			t.Errorf("macos renderer incoherent: %q", persona.Renderer)
		}
	}
}

func TestGPUPersonaUnknownPlatformUsesWindowsPool(t *testing.T) {
	for seed := int64(1); seed <= 50; seed++ {
		unknown := GPUPersonaFor(seed, "solaris")
		empty := GPUPersonaFor(seed, "")
		windows := GPUPersonaFor(seed, "windows")
		if unknown != windows || empty != windows {
			t.Fatalf("seed %d: unknown=%+v empty=%+v windows=%+v",
				seed, unknown, empty, windows)
		}
	}
}
