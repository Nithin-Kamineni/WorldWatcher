import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import type { PushPlan } from '../atlas/parentSync';
import { createAutomationRegistry, type AutomationHost } from './index';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(doc: MapProjectDoc): Promise<Editor> {
  return Editor.open(
    { id: 'c1', name: 'Saltmere Bay', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 1 << 24, diskCapBytes: 1 << 26, autosaveMs: 0 },
  );
}

const PLAN: PushPlan = {
  child: { projectId: 'c1', name: 'Saltmere Bay' },
  chain: [{ projectId: 'p1', name: 'Lowmarch' }],
  levels: [
    {
      level: 1,
      projectId: 'p1',
      name: 'Lowmarch',
      changes: [
        { id: 'r:land:0', level: 1, kind: 'raster', what: 'Land', clash: true, tooSmall: false, mergeable: true, preview: { parent: new Uint8Array(4), child: new Uint8Array(4), size: 2, channels: 1, layerKind: 'land' } },
        { id: 'v:paths:x', level: 1, kind: 'vector', what: 'New path', clash: false, tooSmall: true, mergeable: false },
      ],
    },
  ],
};

function host(ed: Editor) {
  const calls: unknown[] = [];
  const h: AutomationHost = {
    editor: () => ed,
    viewSize: () => ({ width: 100, height: 100 }),
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('no');
    },
    openProject: async () => ed,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('no');
    },
    parentSync: {
      pull: async () => ({ changed: 3, kept: 1, established: false, parentName: 'Lowmarch' }),
      plan: async (_e, d) => {
        calls.push({ plan: d });
        return PLAN;
      },
      push: async (_e, d) => {
        calls.push({ push: d });
        return { plan: PLAN, updated: ['Lowmarch'], clashes: 1 };
      },
    },
  };
  return { h, calls };
}

describe('parent.* automation (Plan 12 S5)', () => {
  it('refuses on a map without a parent', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 1024, height: 512 }));
    const res = await createAutomationRegistry().runBatch(host(ed).h, [{ name: 'parent.pull' }]);
    expect(res.ok).toBe(false);
    expect(res.results[0].error).toMatch(/no parent/);
  });

  it('pull / pushPlan / push / setPushUp go through the host; the plan has no preview bytes', async () => {
    const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
    const ed = await open({ ...doc, parent: { projectId: 'p1', rect: { x: 0, y: 0, width: 512, height: 256 } } });
    const { h, calls } = host(ed);
    const reg = createAutomationRegistry();
    expect((await reg.runBatch(h, [{ name: 'parent.pull' }])).results[0].result).toEqual({ changed: 3, kept: 1, established: false, parentName: 'Lowmarch' });
    const plan = (await reg.runBatch(h, [{ name: 'parent.pushPlan' }])).results[0].result as Record<string, unknown>;
    expect(plan.clashes).toEqual(['r:land:0']);
    expect(plan.mapsToUpdate).toBe(1);
    expect(JSON.stringify(plan)).not.toContain('preview');
    expect((plan.levels as Array<{ tooSmall: unknown }>)[0].tooSmall).toEqual([{ id: 'v:paths:x', what: 'New path' }]);
    const pushed = await reg.runBatch(h, [{ name: 'parent.push', args: { decisions: { 'r:land:0': 'merge' } } }]);
    expect(pushed.ok).toBe(true);
    expect(calls).toContainEqual({ push: { 'r:land:0': 'merge' } });
    await expect(reg.runBatch(h, [{ name: 'parent.push', args: { decisions: { 'r:land:0': 'both' } } }])).rejects.toThrow(/must be one of/);
    expect((await reg.runBatch(h, [{ name: 'parent.setPushUp', args: { on: false } }])).results[0].result).toEqual({ pushUp: false });
    expect(ed.doc.parent?.pushUp).toBe(false);
    // A setting, not an undo step.
    expect(ed.history.snapshot().labels).toEqual([]);
  });
});
