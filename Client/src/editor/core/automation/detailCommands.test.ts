import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry, type AutomationHost } from './index';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(doc: MapProjectDoc): Promise<Editor> {
  return Editor.open(
    { id: 'p1', name: 'Aldmark', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 1 << 24, diskCapBytes: 1 << 26, autosaveMs: 0 },
  );
}

function host(ed: Editor | null) {
  const calls: unknown[] = [];
  const h: AutomationHost = {
    editor: () => ed,
    viewSize: () => ({ width: 100, height: 100 }),
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('no');
    },
    openProject: async () => ed!,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('no');
    },
    createDetailMap: async (e, input) => {
      calls.push({ detail: e.projectId, ...input });
      return { projectId: 'child', width: 8192, height: 4096 };
    },
    repullTerrain: async (e) => {
      calls.push({ repull: e.projectId });
      return 2;
    },
    importWonderdraft: async (input) => {
      calls.push({ wd: input });
      return { projectId: 'imported', report: { summary: { symbolsMatched: 24 } } };
    },
  };
  return { h, calls };
}

describe('detail-map + Wonderdraft automation', () => {
  it('detail.create clamps the rect, defaults the name and 8K, and returns the child', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
    const { h, calls } = host(ed);
    const res = await createAutomationRegistry().runBatch(h, [{ name: 'detail.create', args: { rect: { x: 4000, y: -10, width: 500, height: 300 } } }]);
    expect(res.ok).toBe(true);
    expect(res.results[0].result).toEqual({ projectId: 'child', width: 8192, height: 4096 });
    expect(calls).toEqual([{ detail: 'p1', rect: { x: 3596, y: 0, width: 500, height: 300 }, name: 'Aldmark detail', resolution: '8k' }]);
    ed.dispose();
  });

  it('detail.create with a centre + km: a frame on a globe, a rect on a flat map, mode from the zoom (Plan 12 S5)', async () => {
    const globe = await open(createDocument({ mode: 'atlas', width: 8192, height: 4096, projection: 'equirect' }));
    globe.doc.canvas.units = { name: 'km', perPixel: 40075 / 8192 };
    const g = host(globe);
    const res = await createAutomationRegistry().runBatch(g.h, [{ name: 'detail.create', args: { centre: { x: 4096, y: 1400 }, widthKm: 900, heightKm: 450 } }]);
    expect(res.ok).toBe(true);
    const call = g.calls[0] as { frame: { childWidth: number; childHeight: number; kmPerPx: number }; kind: string; mode: string; rect: { width: number } };
    expect(call.kind).toBe('kingdom');
    expect(call.frame.childWidth).toBe(8192);
    expect(call.frame.childHeight).toBe(4096);
    // World ~4.9 km/px -> 900 km on 8192 px is ~0.11 km/px: ~45x = refine.
    expect(call.mode).toBe('refine');
    globe.dispose();

    const flat = await open(createDocument({ mode: 'atlas', width: 4096, height: 2048 }));
    flat.doc.canvas.units = { name: 'km', perPixel: 2 };
    const f = host(flat);
    expect((await createAutomationRegistry().runBatch(f.h, [{ name: 'detail.create', args: { centre: { x: 2000, y: 1000 }, widthKm: 320, heightKm: 160, mode: 'resample' } }])).ok).toBe(true);
    expect(f.calls[0]).toMatchObject({ rect: { x: 1920, y: 960, width: 160, height: 80 }, mode: 'resample', kind: 'province' });
    // Neither a rect nor a km box: refused.
    expect((await createAutomationRegistry().runBatch(f.h, [{ name: 'detail.create', args: {} }])).ok).toBe(false);
    flat.dispose();
  });

  it('detail.create refuses a battlemap and a bad resolution', async () => {
    const bm = await open(createDocument({ mode: 'battlemap', width: 1024, height: 1024 }));
    expect((await createAutomationRegistry().runBatch(host(bm).h, [{ name: 'detail.create', args: { rect: { x: 0, y: 0, width: 100, height: 100 } } }])).ok).toBe(false);
    bm.dispose();
    const ed = await open(createDocument({ mode: 'atlas', width: 1024, height: 512 }));
    await expect(createAutomationRegistry().runBatch(host(ed).h, [{ name: 'detail.create', args: { rect: { x: 0, y: 0, width: 100, height: 100 }, resolution: '3x' } }])).rejects.toThrow(/Invalid batch/);
    ed.dispose();
  });

  it('detail.repullTerrain needs a detail map', async () => {
    const top = await open(createDocument({ mode: 'atlas', width: 1024, height: 512 }));
    expect((await createAutomationRegistry().runBatch(host(top).h, [{ name: 'detail.repullTerrain', args: {} }])).ok).toBe(false);
    top.dispose();
    const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
    doc.parent = { projectId: '33333333-3333-4333-8333-333333333333', rect: { x: 0, y: 0, width: 256, height: 128 } };
    const child = await open(doc);
    const { h, calls } = host(child);
    const res = await createAutomationRegistry().runBatch(h, [{ name: 'detail.repullTerrain', args: {} }]);
    expect(res.results[0].result).toEqual({ changedLayers: 2 });
    expect(calls).toEqual([{ repull: 'p1' }]);
    child.dispose();
  });

  it('project.importWonderdraft runs without an editor and passes the policy through', async () => {
    const { h, calls } = host(null);
    const res = await createAutomationRegistry().runBatch(h, [{ name: 'project.importWonderdraft', args: { path: 'C:/x.wonderdraft_map', worldId: 'w1', onMissing: 'skip' } }]);
    expect(res.ok).toBe(true);
    expect(res.results[0].result).toMatchObject({ projectId: 'imported' });
    expect(calls).toEqual([{ wd: { path: 'C:/x.wonderdraft_map', worldId: 'w1', campaignId: null, name: undefined, onMissing: 'skip' } }]);
  });
});
