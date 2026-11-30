import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument, type NewMapOptions } from '../document/createDocument';
import { migrate } from '../document/migrate';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { BUILTIN_TEMPLATES } from '../templates/builtins';
import { defaultSnapshotName, type DocOpsHost, type SnapshotRow } from './docopsCommands';
import { createAutomationRegistry, type AutomationHost, type CreateProjectInput } from './index';

const api: ProjectApi = {
  saveDocument: async (_id, revision) => ({ revision: revision + 1 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(doc: MapProjectDoc, id = 'p1'): Promise<Editor> {
  return Editor.open(
    { id, name: 'Aldmark', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 1 << 26, diskCapBytes: 1 << 28, autosaveMs: 0 },
  );
}

/** A host with the docops extension, recording every call. `createProject` + `openProject` make a
 * real editor of what was asked for, like the browser's. */
function makeHost(initial: Editor | null) {
  let ed = initial;
  const calls: Array<[string, ...unknown[]]> = [];
  const snaps: SnapshotRow[] = [];
  const created: CreateProjectInput[] = [];
  const h: AutomationHost & DocOpsHost = {
    editor: () => ed,
    viewSize: () => ({ width: 1600, height: 900 }),
    listProjects: async () => [],
    createProject: async (input) => {
      created.push(input);
      const opts: NewMapOptions = { mode: input.mode, width: input.width, height: input.height, units: input.units, pxPerSquare: input.pxPerSquare, feetPerSquare: input.feetPerSquare };
      ed = await open(migrate(createDocument(opts)), `new${created.length}`);
      return { id: ed.projectId, worldId: input.worldId, campaignId: input.campaignId, name: input.name, slug: null, mode: input.mode, width: input.width, height: input.height, revision: 1 };
    },
    openProject: async () => ed!,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('no');
    },
    editorScope: () => ({ worldId: 'w1', campaignId: 'c1' }),
    createSnapshot: async (e, name, auto) => {
      calls.push(['create', e.projectId, name, auto]);
      const s = { id: `s${snaps.length + 1}`, name, auto, createdAt: '2026-11-29T14:32:00Z' };
      snaps.unshift(s);
      return s;
    },
    listSnapshots: async () => snaps,
    renameSnapshot: async (_e, id, name) => {
      const s = snaps.find((x) => x.id === id)!;
      s.name = name;
      return s;
    },
    deleteSnapshot: async (_e, id) => void calls.push(['delete', id]),
    restoreSnapshot: async (_e, id) => {
      calls.push(['restore', id]);
      return { revision: 9 };
    },
    renameProject: async (e, name) => {
      e.name = name;
      return { name, slug: 'x', revision: 2 };
    },
    duplicateProject: async (e, name) => ({ projectId: 'dup', name: name ?? `${e.name} (copy)` }),
    saveAsTemplate: async (_e, name, description) => ({ id: 't1', name, description: description ?? null, mode: 'atlas', width: 1, height: 1, builtin: false }),
    listTemplates: async () => [{ id: 't1', name: 'Mine', description: null, mode: 'battlemap', width: 1, height: 1, builtin: false }],
    instantiateTemplate: async (id, input) => {
      calls.push(['instantiate', id, input]);
      return { projectId: 'fromT', worldId: input.worldId };
    },
    setMinimap: (v) => void calls.push(['minimap', v]),
  };
  return { h, calls, created, current: () => ed };
}

describe('docops automation', () => {
  it('snapshot.* go through the host; the default name is "Snapshot · d Mon HH:MM"', async () => {
    expect(defaultSnapshotName(new Date(2026, 10, 29, 14, 32))).toBe('Snapshot · 29 Nov 14:32');
    const ed = await open(createDocument({ mode: 'atlas', width: 1024, height: 1024 }));
    const { h, calls } = makeHost(ed);
    const reg = createAutomationRegistry();
    const made = await reg.runBatch(h, [{ name: 'snapshot.create' }, { name: 'snapshot.create', args: { name: 'Before the war', auto: true } }]);
    expect(made.ok).toBe(true);
    expect((made.results[0].result as SnapshotRow).name).toMatch(/^Snapshot · \d+ \w{3} \d\d:\d\d$/);
    expect(calls[1]).toEqual(['create', 'p1', 'Before the war', true]);
    const list = await reg.runBatch(h, [{ name: 'snapshot.list' }, { name: 'snapshot.rename', args: { id: 's1', name: ' Renamed ' } }, { name: 'snapshot.restore', args: { id: 's1' } }, { name: 'snapshot.delete', args: { id: 's2' } }]);
    expect(list.ok).toBe(true);
    expect((list.results[0].result as SnapshotRow[]).map((s) => s.id)).toEqual(['s2', 's1']);
    expect(list.results[1].result).toMatchObject({ name: 'Renamed' });
    expect(list.results[2].result).toEqual({ revision: 9 });
    expect(calls.slice(-2)).toEqual([['restore', 's1'], ['delete', 's2']]);
  });

  it('project.rename / duplicate / saveAsTemplate and minimap.set', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 1024, height: 1024 }));
    const { h, calls } = makeHost(ed);
    const res = await createAutomationRegistry().runBatch(h, [
      { name: 'project.rename', args: { name: 'Westmarch' } },
      { name: 'project.duplicate' },
      { name: 'project.saveAsTemplate', args: { name: 'Coast', description: 'A coast' } },
      { name: 'minimap.set', args: { visible: false } },
    ]);
    expect(res.ok).toBe(true);
    expect(ed.name).toBe('Westmarch');
    expect(res.results[1].result).toEqual({ projectId: 'dup', name: 'Westmarch (copy)' });
    expect(res.results[2].result).toMatchObject({ id: 't1', name: 'Coast', description: 'A coast' });
    expect(calls).toContainEqual(['minimap', false]);
    const bad = await createAutomationRegistry().runBatch(h, [{ name: 'project.rename', args: { name: '   ' } }]);
    expect(bad.ok).toBe(false);
  });

  it('template.list merges the 4 built-ins with saved ones; template.start with a saved template calls instantiate', async () => {
    const { h, calls } = makeHost(null);
    const reg = createAutomationRegistry();
    const list = await reg.runBatch(h, [{ name: 'template.list' }, { name: 'template.list', args: { mode: 'atlas' } }]);
    expect((list.results[0].result as Array<{ id: string }>).map((t) => t.id)).toEqual(['continent', 'archipelago', 'dungeon', 'tavern', 't1']);
    expect((list.results[1].result as Array<{ id: string }>).map((t) => t.id)).toEqual(['continent', 'archipelago', 't1']);
    const started = await reg.runBatch(h, [{ name: 'template.start', args: { templateId: 't1', name: 'From mine' } }]);
    expect(started.ok).toBe(true);
    expect(started.results[0].result).toEqual({ projectId: 'fromT', worldId: 'w1' });
    expect(calls).toContainEqual(['instantiate', 't1', { worldId: 'w1', campaignId: 'c1', name: 'From mine' }]);
    const both = await reg.runBatch(h, [{ name: 'template.start', args: { templateId: 't1', builtin: 'tavern', name: 'x' } }]);
    expect(both.ok).toBe(false);
  });

  it('every built-in recipe produces a valid document in one undo step', { timeout: 60_000 }, async () => {
    for (const t of BUILTIN_TEMPLATES) {
      const { h, created, current } = makeHost(null);
      const res = await createAutomationRegistry().runBatch(h, [{ name: 'template.start', args: { builtin: t.id, name: t.name } }]);
      expect(res.ok, `${t.id}: ${res.error}`).toBe(true);
      expect(created[0]).toMatchObject({ mode: t.mode, width: t.create.width, height: t.create.height, worldId: 'w1', campaignId: 'c1' });
      const ed = current()!;
      expect(ed.history.snapshot().labels).toEqual([`Template: ${t.name}`]);
      // A valid document: migrate() is idempotent over it and it survives JSON.
      const doc = JSON.parse(JSON.stringify(ed.doc)) as MapProjectDoc;
      expect(migrate(doc)).toEqual(doc);
      if (t.mode === 'atlas') {
        expect(ed.raster.get('land')!.tileCount).toBeGreaterThan(0);
        expect(ed.doc.overlays.some((o) => o.kind === 'compass')).toBe(true);
      } else {
        expect(ed.doc.shapes.length).toBeGreaterThan(0);
        expect(ed.doc.walls.length).toBeGreaterThan(0);
        expect(ed.doc.doors.length).toBeGreaterThanOrEqual(2);
        expect(ed.doc.lights.length).toBeGreaterThanOrEqual(3);
      }
      await ed.undo();
      expect(ed.doc.walls.length + ed.doc.overlays.length).toBe(0);
    }
  });

  it('canvas.resize / canvas.crop run without a host resize (node) as one step', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 1024, height: 1024 }));
    const { h } = makeHost(ed);
    const res = await createAutomationRegistry().runBatch(h, [{ name: 'canvas.resize', args: { width: 2048, height: 1024, anchor: 'w' } }, { name: 'canvas.crop', args: { x: 0, y: 0, width: 512, height: 512 } }]);
    expect(res.ok, res.error).toBe(true);
    expect(ed.doc.canvas).toMatchObject({ width: 512, height: 512 });
    expect(ed.history.snapshot().labels).toEqual(['Canvas size', 'Crop canvas']);
  });

  it('canvas.makeGlobeReady pads to 2:1 as ONE step (projection + unexplored padding); host resize gets the extras', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 1536, height: 1024 }));
    const { h } = makeHost(ed);
    const reg = createAutomationRegistry();
    expect(reg.schema().find((c) => c.name === 'canvas.makeGlobeReady')).toBeTruthy();
    expect(reg.check([{ name: 'canvas.makeGlobeReady', args: { position: 'middle' } }]).join('\n')).toMatch(/position/);
    const res = await reg.runBatch(h, [{ name: 'canvas.makeGlobeReady', args: { position: 'e' } }]);
    expect(res.ok, res.error).toBe(true);
    expect(res.results[0].result).toMatchObject({ action: 'padded', width: 2048, height: 1024, padding: [{ x: 0, y: 0, width: 512, height: 1024 }], markedPx: 128 * 256 });
    expect(ed.doc.canvas).toMatchObject({ width: 2048, height: 1024, projection: 'equirect' });
    expect(ed.raster.get('unexplored')!.sample(100, 500)).toBe(255);
    expect(ed.raster.get('unexplored')!.sample(1000, 500)).toBe(0);
    expect(ed.history.snapshot().labels).toEqual(['Make globe-ready']);

    // Through a host resizeCanvas (the browser's save + snapshot path): extras are passed on.
    const ed2 = await open(createDocument({ mode: 'atlas', width: 1024, height: 1024 }), 'p2');
    const { h: h2 } = makeHost(ed2);
    const seen: unknown[] = [];
    const { applyResize } = await import('../canvas/resizeCommand');
    h2.resizeCanvas = async (e, plan, label, extras) => {
      seen.push([label, extras?.canvas]);
      return applyResize(e, plan, label, extras);
    };
    const r2 = await reg.runBatch(h2, [{ name: 'canvas.makeGlobeReady', args: { x: 0, markUnexplored: false } }]);
    expect(r2.ok, r2.error).toBe(true);
    expect(seen).toEqual([['Make globe-ready', { projection: 'equirect' }]]);
    expect(ed2.doc.canvas).toMatchObject({ width: 2048, height: 1024, projection: 'equirect' });
    expect(ed2.raster.get('unexplored')?.tileCount ?? 0).toBe(0);

    // Already 2:1: flips only.
    const r3 = await reg.runBatch(h2, [{ name: 'canvas.makeGlobeReady', args: {} }]);
    expect(r3.results[0].result).toMatchObject({ action: 'unchanged' });
  });
});
