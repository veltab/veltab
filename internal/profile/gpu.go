package profile

import (
	"hash/fnv"
	"strconv"
)

// GPUPersona is the WebGL vendor/renderer pair reported for a
// profile: seed-derived per platform so each profile looks like a
// consistent real GPU without being globally unique.
type GPUPersona struct {
	Vendor   string
	Renderer string
}

var gpuPools = map[string][]GPUPersona{
	"windows": {
		{"Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)"},
		{"Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 Laptop GPU (0x000025A2) Direct3D11 vs_5_0 ps_5_0, D3D11)"},
		{"Google Inc. (Intel)", "ANGLE (Intel, Intel(R) UHD Graphics 770 (0xA780) Direct3D11 vs_5_0 ps_5_0, D3D11)"},
		{"Google Inc. (AMD)", "ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)"},
	},
	"linux": {
		{"Google Inc. (Intel)", "ANGLE (Intel, Mesa Intel(R) UHD Graphics 770 (ADL-S GT1), OpenGL 4.6 (Core Profile) Mesa 23.2.1-1ubuntu3.1~22.04.2)"},
		{"Google Inc. (Intel)", "ANGLE (Intel, Mesa Intel(R) Iris(R) Xe Graphics (ADL GT2), OpenGL 4.6 (Core Profile) Mesa 23.2.1-1ubuntu3.1~22.04.2)"},
		{"Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.6.0 NVIDIA 535.129.03)"},
		{"Google Inc. (AMD)", "ANGLE (AMD, AMD Radeon RX 6600 (navi23, LLVM 15.0.7, DRM 3.49, 6.2.0-39-generic), OpenGL 4.6 (Core Profile) Mesa 23.0.4-0ubuntu1~23.04.1)"},
	},
	"macos": {
		{"Google Inc. (Apple)", "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)"},
		{"Google Inc. (Apple)", "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)"},
	},
}

// GPUPersonaFor picks a deterministic GPU persona for seed and
// platform. Unknown or empty platforms use the windows pool.
func GPUPersonaFor(seed int64, platform string) GPUPersona {
	pool, ok := gpuPools[platform]
	if !ok || len(pool) == 0 {
		pool = gpuPools["windows"]
	}
	h := fnv.New32a()
	_, _ = h.Write([]byte(strconv.FormatInt(seed, 10)))
	idx := int(h.Sum32() % uint32(len(pool)))
	return pool[idx]
}
