/** What this PC can do, and which performance profile that earns (Plan/04 §2, Phase 0).
 *
 * Two halves on purpose:
 *   - `detectHardware()` asks the browser (WebGPU adapter, WebGL2 renderer string, CPU threads,
 *     `deviceMemory`). It touches real APIs and is not unit-tested.
 *   - Everything else here is pure: parsing the renderer string, the profile table and
 *     `pickProfile`, which turns facts + a benchmark into a recommendation with its reasons.
 *     Those carry the decisions, so those carry the tests (`hardware.test.ts`).
 *
 * A profile is only a recommendation. The DM can override it in Settings > Performance. */

export type RendererPreference = 'webgpu' | 'webgl';
export type ProfileId = 'high' | 'balanced' | 'low';

const MB = 1024 * 1024;

export interface ProfileSpec {
  id: ProfileId;
  label: string;
  /** Side of a new map in px (Plan R3: 8K default, 4K on Low). */
  defaultMapSize: 4096 | 8192;
  /** VRAM the tile cache may hold before the Memory Governor starts evicting (Plan/04 §4.2). */
  gpuCacheBytes: number;
  /** Undo history kept in RAM before it spills to disk (OPFS). */
  undoRamBytes: number;
  /** Undo history on disk before the oldest steps are dropped, with a notice (S6). */
  undoDiskBytes: number;
}

export const PROFILES: Record<ProfileId, ProfileSpec> = {
  high: { id: 'high', label: 'High', defaultMapSize: 8192, gpuCacheBytes: 1536 * MB, undoRamBytes: 512 * MB, undoDiskBytes: 4096 * MB },
  balanced: { id: 'balanced', label: 'Balanced', defaultMapSize: 8192, gpuCacheBytes: 768 * MB, undoRamBytes: 256 * MB, undoDiskBytes: 4096 * MB },
  low: { id: 'low', label: 'Low', defaultMapSize: 4096, gpuCacheBytes: 384 * MB, undoRamBytes: 128 * MB, undoDiskBytes: 2048 * MB },
};

export const PROFILE_ORDER: ProfileId[] = ['high', 'balanced', 'low'];

export interface HardwareFacts {
  webgpu: boolean;
  webgl2: boolean;
  /** Human-readable GPU name, e.g. "NVIDIA GeForce RTX 3070". Null when the browser hides it. */
  gpuName: string | null;
  /** WebGPU adapter vendor ('nvidia', 'amd', 'intel', ...) or the WebGL vendor. */
  gpuVendor: string | null;
  /** SwiftShader / llvmpipe / Microsoft Basic Render: a CPU pretending to be a GPU. */
  softwareRenderer: boolean;
  /** WebGPU `maxTextureDimension2D`, else WebGL `MAX_TEXTURE_SIZE`; 0 when there is no GPU path. */
  maxTextureDimension2D: number;
  /** WebGPU `maxBufferSize`; null on WebGL. */
  maxBufferSize: number | null;
  cpuThreads: number;
  /** `navigator.deviceMemory` in GB, rounded down to a power of two; older Chrome capped it at 8,
   * Chrome 151 reports up to 32. Null outside Chromium. */
  deviceMemoryGb: number | null;
}

/** The 2-second micro-benchmark (engine/benchmark.ts). */
export interface BenchmarkResult {
  renderer: RendererPreference;
  /** Sprites the GPU path drew per millisecond of wall time, with a GPU sync each frame. */
  spritesPerMs: number;
  /** Milliseconds for a fixed CPU task (a 1024² distance transform), single thread. */
  cpuTaskMs: number;
  durationMs: number;
}

/** Thresholds for the benchmark, calibrated on the production build (see checklist ED0).
 * A discrete desktop GPU draws well over 2,000 sprites/ms here; integrated graphics manages a
 * few hundred; SwiftShader a few dozen. */
export const BENCH_HIGH_SPRITES_PER_MS = 1500;
export const BENCH_LOW_SPRITES_PER_MS = 250;
/** A 1024² distance transform takes ~25-40 ms on a recent desktop core. */
export const BENCH_LOW_CPU_TASK_MS = 150;

export interface ProfilePick {
  id: ProfileId;
  /** Why, in words the consent dialog can show. Every rule that fired adds a line. */
  reasons: string[];
}

/** The recommendation. Rules, in order of severity:
 *   Low      - no GPU path at all, a software renderer, textures under 8192 (an 8K map cannot
 *              be one texture), under 4 GB of RAM, under 4 threads, or a weak benchmark;
 *   High     - WebGPU, 16K textures, 8+ threads, 8 GB (the browser's ceiling), and a benchmark
 *              that did not say otherwise;
 *   Balanced - everything in between. */
export function pickProfile(facts: HardwareFacts, bench: BenchmarkResult | null): ProfilePick {
  const low: string[] = [];
  if (!facts.webgpu && !facts.webgl2) low.push('No WebGPU or WebGL2 - basic mode only');
  if (facts.softwareRenderer) low.push('The browser is drawing on the CPU (software renderer)');
  if (facts.maxTextureDimension2D > 0 && facts.maxTextureDimension2D < 8192)
    low.push(`Largest texture is ${facts.maxTextureDimension2D}px (8K needs 8192)`);
  if (facts.deviceMemoryGb !== null && facts.deviceMemoryGb < 4) low.push(`${facts.deviceMemoryGb} GB of RAM`);
  if (facts.cpuThreads > 0 && facts.cpuThreads < 4) low.push(`${facts.cpuThreads} CPU threads`);
  if (bench && bench.spritesPerMs < BENCH_LOW_SPRITES_PER_MS) low.push('Graphics benchmark was slow');
  if (bench && bench.cpuTaskMs > BENCH_LOW_CPU_TASK_MS) low.push('CPU benchmark was slow');
  if (low.length) return { id: 'low', reasons: low };

  const notHigh: string[] = [];
  if (!facts.webgpu) notHigh.push('WebGL2 only (no WebGPU)');
  if (facts.maxTextureDimension2D < 16384) notHigh.push('Textures top out below 16K');
  if (facts.cpuThreads < 8) notHigh.push(`${facts.cpuThreads} CPU threads (High wants 8+)`);
  if (facts.deviceMemoryGb !== null && facts.deviceMemoryGb < 8) notHigh.push(`${facts.deviceMemoryGb} GB of RAM (High wants 8+)`);
  if (bench && bench.spritesPerMs < BENCH_HIGH_SPRITES_PER_MS) notHigh.push('Graphics benchmark was mid-range');
  if (notHigh.length) return { id: 'balanced', reasons: notHigh };

  const reasons = ['WebGPU with 16K textures', `${facts.cpuThreads} CPU threads`];
  if (bench) reasons.push(`Benchmark: ${Math.round(bench.spritesPerMs).toLocaleString()} sprites/ms`);
  return { id: 'high', reasons };
}

/** Which renderer to ask Pixi for. WebGPU unless it is missing or the DM forced WebGL2. */
export function preferredRenderer(facts: Pick<HardwareFacts, 'webgpu'>, forceWebGL2: boolean): RendererPreference {
  return facts.webgpu && !forceWebGL2 ? 'webgpu' : 'webgl';
}

/** Workers for heavy jobs: every core but the one the UI runs on (Plan/04 §2). */
export function workerCount(cpuThreads: number): number {
  return Math.max(1, Math.min(16, (cpuThreads || 2) - 1));
}

const SOFTWARE_RE = /swiftshader|llvmpipe|softpipe|basic render|software adapter|microsoft basic/i;

export function isSoftwareRendererName(name: string | null | undefined): boolean {
  return !!name && SOFTWARE_RE.test(name);
}

/** "ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 (0x00002484) Direct3D11 vs_5_0 ps_5_0, D3D11)"
 *  -> "NVIDIA GeForce RTX 3070". Non-ANGLE strings come back trimmed. */
export function parseRendererName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const angle = /^ANGLE \((.*)\)$/.exec(trimmed);
  if (!angle) return trimmed || null;
  // Split on commas that are not inside parentheses.
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of angle[1]) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += ch;
  }
  parts.push(current.trim());
  const device = parts.length >= 2 ? parts[1] : parts[0];
  const cleaned = device
    .replace(/\(0x[0-9a-f]+\)/gi, '')
    .replace(/\b(Direct3D\d*|D3D\d+|vs_\d_\d|ps_\d_\d|OpenGL.*|Vulkan.*|Metal.*)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || null;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * MB) return `${(bytes / (1024 * MB)).toFixed(bytes % (1024 * MB) === 0 ? 0 : 1)} GB`;
  return `${Math.round(bytes / MB)} MB`;
}

// ---------------------------------------------------------------------------------------
// Browser probing (not unit-tested; everything it decides with is above).

interface GpuAdapterLike {
  limits: { maxTextureDimension2D: number; maxBufferSize: number };
  info?: { vendor?: string; architecture?: string; description?: string; device?: string; isFallbackAdapter?: boolean };
  isFallbackAdapter?: boolean;
}

interface NavigatorGpu {
  gpu?: { requestAdapter(opts?: { powerPreference?: 'high-performance' | 'low-power' }): Promise<GpuAdapterLike | null> };
  deviceMemory?: number;
}

async function probeWebGpu(): Promise<GpuAdapterLike | null> {
  const nav = navigator as Navigator & NavigatorGpu;
  if (!nav.gpu) return null;
  try {
    return await nav.gpu.requestAdapter({ powerPreference: 'high-performance' });
  } catch {
    return null;
  }
}

function probeWebGl2(): { name: string | null; vendor: string | null; maxTexture: number } | null {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { powerPreference: 'high-performance' });
    if (!gl) return null;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const name = dbg ? (gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) as string) : (gl.getParameter(gl.RENDERER) as string);
    const vendor = dbg ? (gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) as string) : (gl.getParameter(gl.VENDOR) as string);
    const maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { name, vendor, maxTexture };
  } catch {
    return null;
  }
}

export async function detectHardware(): Promise<HardwareFacts> {
  const nav = navigator as Navigator & NavigatorGpu;
  const [adapter, gl] = [await probeWebGpu(), probeWebGl2()];
  const rawName = gl?.name ?? null;
  const adapterDescription = adapter?.info?.description || adapter?.info?.device || null;
  const gpuName = parseRendererName(rawName) ?? adapterDescription;
  const fallback = !!(adapter?.info?.isFallbackAdapter ?? adapter?.isFallbackAdapter);
  return {
    webgpu: !!adapter && !fallback,
    webgl2: !!gl,
    gpuName,
    gpuVendor: adapter?.info?.vendor || gl?.vendor || null,
    softwareRenderer: fallback || isSoftwareRendererName(rawName) || isSoftwareRendererName(adapterDescription),
    maxTextureDimension2D: adapter?.limits.maxTextureDimension2D ?? gl?.maxTexture ?? 0,
    maxBufferSize: adapter?.limits.maxBufferSize ?? null,
    cpuThreads: navigator.hardwareConcurrency || 0,
    deviceMemoryGb: typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null,
  };
}
