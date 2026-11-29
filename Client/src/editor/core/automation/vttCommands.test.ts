import { describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { MapProjectDoc } from '../document/types';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { validate } from './schema';
import { DD2VTT_SCHEMA } from '../battle/dd2vtt';
import { createAutomationRegistry, type AutomationHost } from './index';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

async function open(doc: MapProjectDoc): Promise<Editor> {
  return Editor.open(
    { id: 'p1', name: 'Crypt', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 1 << 24, diskCapBytes: 1 << 26, autosaveMs: 0 },
  );
}

function battlemap(): MapProjectDoc {
  const doc = createDocument({ mode: 'battlemap', width: 1400, height: 700 });
  const wl = doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'walls')!.id;
  doc.walls = [{ id: 'w1', layer: wl, points: [0, 0, 700, 0] }];
  doc.doors = [{ id: 'd1', layer: wl, points: [700, 0, 840, 0] }];
  doc.floors = [{ id: 'f1', name: 'Ground floor' }, { id: 'f2', name: 'Cellar' }];
  return doc;
}

function host(ed: Editor | null) {
  const calls: unknown[] = [];
  const events: Array<{ type: string; data?: unknown }> = [];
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
    emit: (type, data) => events.push({ type, data }),
    exportVtt: async (e, opts, onProgress) => {
      calls.push({ export: e.projectId, ...opts });
      onProgress({ phase: 'rendering', progress: 0.5, message: 'half' });
      return { floorId: opts.floorId, url: `http://x/vtt/files/${opts.floorId}`, fileName: 'Crypt.dd2vtt', bytes: 10, width: 1000, height: 500, summary: { walls: 1, doors: 1, secretDoors: 0, lights: 0, pxPerGrid: opts.pxPerGrid, squares: { x: 10, y: 5 } } };
    },
    importVtt: async (input) => {
      calls.push({ import: input });
      return { projectId: 'p9', name: 'Crypt', width: 1000, height: 500, summary: { walls: 1, doors: 1, lights: 0, skipped: 0, squares: { x: 10, y: 5 }, pxPerSquare: 100, night: 0 } };
    },
  };
  return { h, calls, events };
}

describe('vtt automation', () => {
  it('vtt.preview returns a schema-valid file for the active floor', async () => {
    const ed = await open(battlemap());
    const res = await createAutomationRegistry().runBatch(host(ed).h, [{ name: 'vtt.preview', args: { pxPerGrid: 70 } }]);
    expect(res.ok).toBe(true);
    const out = res.results[0].result as { file: Record<string, unknown>; imageWidth: number };
    expect(validate(DD2VTT_SCHEMA, { ...out.file, image: 'x' })).toEqual([]);
    expect(out.imageWidth).toBe(700);
    expect(out.file.line_of_sight).toEqual([[{ x: 0, y: 0 }, { x: 5, y: 0 }]]);
    ed.dispose();
  });

  it('vtt.export runs the host once per floor and forwards progress', async () => {
    const ed = await open(battlemap());
    const { h, calls, events } = host(ed);
    const reg = createAutomationRegistry();
    const one = await reg.runBatch(h, [{ name: 'vtt.export', args: {} }]);
    expect(one.ok).toBe(true);
    expect(calls).toEqual([{ export: 'p1', floorId: 'f1', pxPerGrid: 100, grid: false }]);
    expect(events.find((e) => e.type === 'vtt.progress')?.data).toMatchObject({ projectId: 'p1', floorId: 'f1' });
    calls.length = 0;
    const all = await reg.runBatch(h, [{ name: 'vtt.export', args: { allFloors: true, pxPerGrid: 140, grid: true } }]);
    expect((all.results[0].result as { files: unknown[] }).files).toHaveLength(2);
    expect(calls).toEqual([
      { export: 'p1', floorId: 'f1', pxPerGrid: 140, grid: true },
      { export: 'p1', floorId: 'f2', pxPerGrid: 140, grid: true },
    ]);
    expect((await reg.runBatch(h, [{ name: 'vtt.export', args: { floorId: 'nope' } }])).ok).toBe(false);
    await expect(reg.runBatch(h, [{ name: 'vtt.export', args: { pxPerGrid: 5 } }])).rejects.toThrow(/>= 10/); // schema minimum
    ed.dispose();
  });

  it('vtt.export refuses an atlas map', async () => {
    const ed = await open(createDocument({ mode: 'atlas', width: 1024, height: 512 }));
    expect((await createAutomationRegistry().runBatch(host(ed).h, [{ name: 'vtt.export', args: {} }])).ok).toBe(false);
    ed.dispose();
  });

  it('vtt.import needs exactly one source and no open editor', async () => {
    const { h, calls } = host(null);
    const reg = createAutomationRegistry();
    const res = await reg.runBatch(h, [{ name: 'vtt.import', args: { base64: 'e30=', fileName: 'a.dd2vtt', worldId: 'w1' } }]);
    expect(res.ok).toBe(true);
    expect(res.results[0].result).toMatchObject({ projectId: 'p9' });
    expect(calls).toEqual([{ import: { base64: 'e30=', fileName: 'a.dd2vtt', worldId: 'w1' } }]);
    expect((await reg.runBatch(h, [{ name: 'vtt.import', args: {} }])).ok).toBe(false);
    expect((await reg.runBatch(h, [{ name: 'vtt.import', args: { path: 'a', url: 'b' } }])).ok).toBe(false);
  });
});
