import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';
import type { SoakSample, SoakSurfaceStats } from './soakCommands';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor | null;
let registry: CommandRegistry;
let host: AutomationHost;
let surfaceCalls: Array<{ gc: boolean; reset: boolean; uaMemory: boolean }>;
let lost: Array<{ wait: boolean; timeoutMs: number }>;

const surface = (kind: SoakSurfaceStats['surface']): SoakSurfaceStats => ({
  surface: kind,
  renderer: 'webgl',
  heap: { usedBytes: 100, totalBytes: 200, limitBytes: 1000, afterGc: true },
  uaMemoryBytes: null,
  gpu: { bytes: 5, budget: 10 },
  governor: { step: 0, maxStep: 1, reason: '', contextLosses: 2, rebuilds: 2 },
  frames: { frames: 60, fps: 60, intervalP50: 16.7, intervalP95: 17, workP50: 1, workP95: 2, workMax: 3 },
  framesRendered: 600,
  domNodes: 1234,
});

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 2048, height: 1024 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registry = createAutomationRegistry();
  surfaceCalls = [];
  lost = [];
  host = {
    editor: () => editor,
    viewSize: () => ({ width: 800, height: 600 }),
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('n/a');
    },
    openProject: async () => editor!,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('n/a');
    },
    soakSurface: async (opts) => {
      surfaceCalls.push(opts);
      return surface(editor ? 'editor' : 'playMap');
    },
    loseContext: async (opts) => {
      lost.push(opts);
      return { surface: 'editor', rendererBefore: 'webgl', rendererAfter: 'webgl', contextLosses: 1, rebuilds: 1, rebuildMs: 120 };
    },
  };
});

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return { result: res.results[0].result as never, steps: res.steps };
};

describe('soak.sample', () => {
  it('adds the editor tile cache and undo memory (with caps) to the surface numbers, records no step', async () => {
    await editor!.editRaster('land', 'paint', (s) => s.writeRegion(0, 0, 64, 64, new Uint8Array(64 * 64).fill(255)));
    const { result, steps } = await run('soak.sample');
    const s = result as SoakSample;
    expect(steps).toBe(0);
    expect(s.surface).toBe('editor');
    expect(s.tiles!.count).toBeGreaterThan(0);
    expect(s.tiles!.bytes).toBe(s.tiles!.count * 512 * 512);
    expect(s.undo!.steps).toBe(1);
    expect(s.undo!.ramCapBytes).toBe(64 << 20);
    expect(s.undo!.diskCapBytes).toBe(1 << 30);
    expect(s.gpu).toEqual({ bytes: 5, budget: 10 });
    // gc + reset default on, uaMemory off
    expect(surfaceCalls).toEqual([{ gc: true, reset: true, uaMemory: false }]);
  });

  it('works without an editor (the play map) and passes the flags through', async () => {
    editor = null;
    const { result } = await run('soak.sample', { gc: false, reset: false, uaMemory: true });
    const s = result as SoakSample;
    expect(s.surface).toBe('playMap');
    expect(s.tiles).toBeNull();
    expect(s.undo).toBeNull();
    expect(surfaceCalls).toEqual([{ gc: false, reset: false, uaMemory: true }]);
  });

  it('fails clearly on a host that cannot sample', async () => {
    delete host.soakSurface;
    const res = await registry.runBatch(host, [{ name: 'soak.sample' }]);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/browser host/);
  });
});

describe('debug.loseContext', () => {
  it('waits for the rebuild by default, 20 s timeout', async () => {
    const { result, steps } = await run('debug.loseContext');
    expect(steps).toBe(0);
    expect(lost).toEqual([{ wait: true, timeoutMs: 20_000 }]);
    expect((result as { rebuilds: number }).rebuilds).toBe(1);
  });

  it('can fire and forget; rejects a silly timeout', async () => {
    await run('debug.loseContext', { wait: false, timeoutMs: 5000 });
    expect(lost).toEqual([{ wait: false, timeoutMs: 5000 }]);
    await expect(registry.runBatch(host, [{ name: 'debug.loseContext', args: { timeoutMs: 5 } }])).rejects.toThrow(/Invalid batch/);
  });
});
