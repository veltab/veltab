/**
 * WebGL vendor/renderer personas, seed-derived per platform so each
 * profile looks like a consistent real GPU without being globally
 * unique. Ported from the Go agent (internal/profile/gpu.go).
 *
 * Every persona also pins the GPU's WebGL capability ceiling
 * (GpuCaps): a persona that names a real card but reports the
 * software renderer's caps (e.g. maxTextureSize 8192 from
 * SwiftShader under a Radeon RX 6600 renderer string) contradicts
 * itself in one getParameter call, so strings and caps are derived
 * together here and replayed together by the guest.
 */

import type { GpuCaps } from "@veltab/contract";

export interface GpuPersona {
  vendor: string;
  renderer: string;
  caps: GpuCaps;
}

/**
 * Capability profile of ANGLE on a real desktop GPU (D3D11 and
 * Metal backends report the same WebGL ceilings for the cards in
 * the pools below): 16K textures across the board, ANGLE's uniform
 * and varying vector counts.
 */
const ANGLE_CAPS: GpuCaps = {
  maxTextureSize: 16384,
  maxCubeMapTextureSize: 16384,
  maxRenderbufferSize: 16384,
  maxViewportWidth: 16384,
  maxViewportHeight: 16384,
  maxVertexAttribs: 16,
  maxFragmentUniformVectors: 1024,
  maxVertexUniformVectors: 1024,
  maxVaryingVectors: 30,
  maxCombinedTextureImageUnits: 32,
  maxTextureImageUnits: 16,
  maxVertexTextureImageUnits: 16,
  maxAnisotropy: 16,
};

/** Capability profile of Mesa's OpenGL drivers (Intel/AMD pools). */
const MESA_CAPS: GpuCaps = {
  maxTextureSize: 16384,
  maxCubeMapTextureSize: 16384,
  maxRenderbufferSize: 16384,
  maxViewportWidth: 16384,
  maxViewportHeight: 16384,
  maxVertexAttribs: 16,
  maxFragmentUniformVectors: 1024,
  maxVertexUniformVectors: 1024,
  maxVaryingVectors: 16,
  maxCombinedTextureImageUnits: 32,
  maxTextureImageUnits: 16,
  maxVertexTextureImageUnits: 16,
  maxAnisotropy: 16,
};

const GPU_POOLS: Record<string, GpuPersona[]> = {
  windows: [
    { vendor: "Google Inc. (NVIDIA)", renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)", caps: ANGLE_CAPS },
    { vendor: "Google Inc. (NVIDIA)", renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3050 Laptop GPU (0x000025A2) Direct3D11 vs_5_0 ps_5_0, D3D11)", caps: ANGLE_CAPS },
    { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Intel(R) UHD Graphics 770 (0xA780) Direct3D11 vs_5_0 ps_5_0, D3D11)", caps: ANGLE_CAPS },
    { vendor: "Google Inc. (AMD)", renderer: "ANGLE (AMD, AMD Radeon RX 6600 (0x000073FF) Direct3D11 vs_5_0 ps_5_0, D3D11)", caps: ANGLE_CAPS },
  ],
  linux: [
    { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Mesa Intel(R) UHD Graphics 770 (ADL-S GT1), OpenGL 4.6 (Core Profile) Mesa 23.2.1-1ubuntu3.1~22.04.2)", caps: MESA_CAPS },
    { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Mesa Intel(R) Iris(R) Xe Graphics (ADL GT2), OpenGL 4.6 (Core Profile) Mesa 23.2.1-1ubuntu3.1~22.04.2)", caps: MESA_CAPS },
    { vendor: "Google Inc. (NVIDIA)", renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.6.0 NVIDIA 535.129.03)", caps: ANGLE_CAPS },
    { vendor: "Google Inc. (AMD)", renderer: "ANGLE (AMD, AMD Radeon RX 6600 (navi23, LLVM 15.0.7, DRM 3.49, 6.2.0-39-generic), OpenGL 4.6 (Core Profile) Mesa 23.0.4-0ubuntu1~23.04.1)", caps: MESA_CAPS },
  ],
  macos: [
    { vendor: "Google Inc. (Apple)", renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)", caps: ANGLE_CAPS },
    { vendor: "Google Inc. (Apple)", renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)", caps: ANGLE_CAPS },
  ],
};

/** FNV-1a 32-bit hash (matches the Go fnv.New32a derivation). */
export function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/** Deterministic GPU persona for a seed and platform. */
export function gpuPersonaFor(seed: number, platform: string): GpuPersona {
  const pool = GPU_POOLS[platform]?.length ? GPU_POOLS[platform]! : GPU_POOLS["windows"]!;
  const index = fnv1a32(String(seed)) % pool.length;
  return pool[index]!;
}
