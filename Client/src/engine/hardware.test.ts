import { describe, expect, it } from 'vitest';
import {
  BENCH_HIGH_SPRITES_PER_MS,
  BENCH_LOW_SPRITES_PER_MS,
  PROFILES,
  formatBytes,
  isSoftwareRendererName,
  parseRendererName,
  pickProfile,
  preferredRenderer,
  workerCount,
  type BenchmarkResult,
  type HardwareFacts,
} from './hardware';

const desktop: HardwareFacts = {
  webgpu: true,
  webgl2: true,
  gpuName: 'NVIDIA GeForce RTX 3070',
  gpuVendor: 'nvidia',
  softwareRenderer: false,
  maxTextureDimension2D: 16384,
  maxBufferSize: 4294967296,
  cpuThreads: 16,
  deviceMemoryGb: 8,
};

const bench = (spritesPerMs: number, cpuTaskMs = 30): BenchmarkResult => ({ renderer: 'webgpu', spritesPerMs, cpuTaskMs, durationMs: 2000 });

describe('pickProfile', () => {
  it('a discrete-GPU desktop with WebGPU gets High', () => {
    expect(pickProfile(desktop, bench(BENCH_HIGH_SPRITES_PER_MS * 2)).id).toBe('high');
    expect(pickProfile(desktop, null).id).toBe('high');
  });

  it('WebGL2 only drops to Balanced, and says why', () => {
    const pick = pickProfile({ ...desktop, webgpu: false }, null);
    expect(pick.id).toBe('balanced');
    expect(pick.reasons.join(' ')).toMatch(/WebGL2 only/);
  });

  it('a mid-range benchmark is Balanced even on good specs', () => {
    expect(pickProfile(desktop, bench(BENCH_HIGH_SPRITES_PER_MS - 1)).id).toBe('balanced');
  });

  it('a software renderer is always Low, whatever else it claims', () => {
    const pick = pickProfile({ ...desktop, softwareRenderer: true }, bench(99999));
    expect(pick.id).toBe('low');
    expect(pick.reasons[0]).toMatch(/software/);
  });

  it('textures under 8192 cannot hold an 8K map: Low', () => {
    expect(pickProfile({ ...desktop, maxTextureDimension2D: 4096 }, null).id).toBe('low');
  });

  it('no GPU path at all is Low (basic mode)', () => {
    expect(pickProfile({ ...desktop, webgpu: false, webgl2: false, maxTextureDimension2D: 0 }, null).id).toBe('low');
  });

  it('little RAM, few threads or a slow benchmark are each enough for Low', () => {
    expect(pickProfile({ ...desktop, deviceMemoryGb: 2 }, null).id).toBe('low');
    expect(pickProfile({ ...desktop, cpuThreads: 2 }, null).id).toBe('low');
    expect(pickProfile(desktop, bench(BENCH_LOW_SPRITES_PER_MS - 1)).id).toBe('low');
    expect(pickProfile(desktop, bench(5000, 400)).id).toBe('low');
  });

  it('unknown deviceMemory (Firefox/Safari) does not block High', () => {
    expect(pickProfile({ ...desktop, deviceMemoryGb: null }, null).id).toBe('high');
  });

  it('Low maps default to 4K, the others to 8K (R3)', () => {
    expect(PROFILES.low.defaultMapSize).toBe(4096);
    expect(PROFILES.balanced.defaultMapSize).toBe(8192);
    expect(PROFILES.high.defaultMapSize).toBe(8192);
    expect(PROFILES.high.gpuCacheBytes).toBeGreaterThan(PROFILES.balanced.gpuCacheBytes);
    expect(PROFILES.balanced.gpuCacheBytes).toBeGreaterThan(PROFILES.low.gpuCacheBytes);
  });
});

describe('renderer and worker choice', () => {
  it('prefers WebGPU unless forced or missing', () => {
    expect(preferredRenderer({ webgpu: true }, false)).toBe('webgpu');
    expect(preferredRenderer({ webgpu: true }, true)).toBe('webgl');
    expect(preferredRenderer({ webgpu: false }, false)).toBe('webgl');
  });

  it('leaves one core for the UI, at least one worker, at most 16', () => {
    expect(workerCount(16)).toBe(15);
    expect(workerCount(1)).toBe(1);
    expect(workerCount(0)).toBe(1);
    expect(workerCount(64)).toBe(16);
  });
});

describe('renderer strings', () => {
  it('pulls the device name out of an ANGLE string', () => {
    expect(parseRendererName('ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 (0x00002484) Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(
      'NVIDIA GeForce RTX 3070',
    );
    expect(parseRendererName('ANGLE (Intel, Intel(R) UHD Graphics 620 (0x00005917) Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(
      'Intel(R) UHD Graphics 620',
    );
  });

  it('passes other strings through, and null through', () => {
    expect(parseRendererName('Apple M2')).toBe('Apple M2');
    expect(parseRendererName(null)).toBeNull();
    expect(parseRendererName('')).toBeNull();
  });

  it('recognises software renderers', () => {
    expect(isSoftwareRendererName('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe(true);
    expect(isSoftwareRendererName('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true);
    expect(isSoftwareRendererName('Microsoft Basic Render Driver')).toBe(true);
    expect(isSoftwareRendererName('NVIDIA GeForce RTX 3070')).toBe(false);
  });

  it('formats byte budgets the way the dialog shows them', () => {
    expect(formatBytes(PROFILES.high.gpuCacheBytes)).toBe('1.5 GB');
    expect(formatBytes(PROFILES.balanced.gpuCacheBytes)).toBe('768 MB');
    expect(formatBytes(4096 * 1024 * 1024)).toBe('4 GB');
  });
});
