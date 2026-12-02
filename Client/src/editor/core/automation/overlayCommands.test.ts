import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { overlayUi } from '../overlay/overlayActions';
import { createAutomationRegistry, type AutomationHost } from './index';
import type { CommandRegistry } from './registry';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 8192, height: 4096 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  registry = createAutomationRegistry();
  host = {
    editor: () => editor,
    viewSize: () => ({ width: 800, height: 600 }),
    listProjects: async () => [],
    createProject: async () => {
      throw new Error('n/a');
    },
    openProject: async () => editor,
    navigate: async () => ({ path: '/' }),
    exportProject: async () => {
      throw new Error('n/a');
    },
  };
});

const batch = (commands: Array<{ name: string; args?: unknown }>) => registry.runBatch(host, commands);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const run = async (name: string, args: unknown = {}): Promise<Record<string, any>> => {
  const res = await batch([{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};
const labels = () => {
  const s = editor.history.snapshot();
  return s.labels.slice(0, s.cursor);
};

describe('overlay automation commands', () => {
  it('registers every command, validates before running', async () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['box.add', 'box.update', 'frame.set', 'frame.clear', 'compass.add', 'windrose.add', 'scaleBar.add', 'overlay.update', 'overlay.delete', 'overlay.list', 'overlay.styles']) expect(names).toContain(n);
    await expect(batch([{ name: 'box.add', args: { cx: 0, cy: 0, width: 10, height: 10, texture: 'nope' } }])).rejects.toThrow();
    await expect(batch([{ name: 'frame.set', args: { texture: 'nope' } }])).rejects.toThrow();
    await expect(run('compass.add', { x: 1, y: 1, tint: 'red' })).rejects.toThrow(/rrggbb/);
  });

  it('box.add / box.update: on a new Overlays layer, rotation in degrees, one step each', async () => {
    const a = await run('box.add', { cx: 1000, cy: 800, width: 600, height: 200, rotation: 90, texture: 'old_ink_opaque', tint: '#ddccaa' });
    expect(a.item).toMatchObject({ kind: 'box', cx: 1000, cy: 800, width: 600, height: 200, rotation: 90, texture: 'old_ink_opaque', tint: '#ddccaa' });
    expect(allLayers(editor.doc).find((l) => l.id === a.layerId)).toMatchObject({ kind: 'overlays', name: 'Overlays' });
    expect(editor.vectorItem('overlays', a.id)).toMatchObject({ rx: 300, ry: 100 });
    expect(overlayUi(editor).selected).toBe(a.id);
    const u = await run('box.update', { id: a.id, width: 800, marginScale: 2, texture: 'celtic_dotted' });
    expect(u.item).toMatchObject({ width: 800, height: 200, marginScale: 2, texture: 'celtic_dotted' });
    expect(labels().slice(-1)[0]).toBe('Edit box (via automation)');
    await editor.undo();
    expect(editor.vectorItem('overlays', a.id)).toMatchObject({ rx: 300, texture: 'old_ink_opaque' });
  });

  it('frame.set keeps one frame per map; frame.clear removes it', async () => {
    await run('frame.set', { texture: 'hatch_opaque' });
    await run('frame.set', { tint: '#aa8866', scale: 1.5 });
    const frames = editor.doc.overlays.filter((o) => o.kind === 'frame');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ texture: 'hatch_opaque', tint: '#aa8866', scale: 1.5 });
    expect(labels().slice(-2)).toEqual(['Add frame (via automation)', 'Change frame (via automation)']);
    expect(await run('frame.clear')).toEqual({ removed: true });
    expect(await run('frame.clear')).toEqual({ removed: false });
  });

  it('compass / windrose / scale bar adds with map-scaled defaults; scale bar follows the units', async () => {
    const c = await run('compass.add', { x: 7000, y: 3400 });
    expect(c.item).toMatchObject({ kind: 'compass', assetId: null, size: Math.round(8192 * 0.09) });
    const w = await run('windrose.add', { x: 4000, y: 2000, divisions: 32, circles: 2 });
    expect(w.item).toMatchObject({ kind: 'windrose', divisions: 32, circles: 2, outerRadius: Math.round(Math.hypot(8192, 4096)) });
    const s = await run('scaleBar.add', { x: 500, y: 3800, segments: 5, segmentUnits: 20, unitLabel: '' });
    const per = editor.doc.canvas.units.perPixel;
    expect(s.item.lengthPx).toBeCloseTo((5 * 20) / per, 1);
    expect(s.item.bounds.width).toBeGreaterThan(s.item.lengthPx);
    const list = await run('overlay.list', {});
    expect(list.total).toBe(3);
    expect((await run('overlay.list', { kind: 'scaleBar' })).overlays).toHaveLength(1);
    const styles = await run('overlay.styles');
    expect(styles.boxes).toContain('fancy_paper');
    expect(styles.frames).toHaveLength(17);
    expect(styles.units.name).toBe(editor.doc.canvas.units.name);
  });

  it('Plan 12 S10 R12: scaleBar.add / overlay.update take daysPace', async () => {
    const s = await run('scaleBar.add', { x: 500, y: 3800, segments: 4, segmentUnits: 24, daysPace: 'normal' });
    const unit = editor.doc.canvas.units.name;
    expect(s.item.daysPace).toBe('normal');
    if (unit === 'mi' || unit === 'km') expect(s.item.days.days).toBeCloseTo(unit === 'mi' ? 4 : 96 / (24 * 1.609344), 2);
    await expect(run('scaleBar.add', { x: 500, y: 3800, daysPace: 'warp' })).rejects.toThrow();
    const u = await run('overlay.update', { id: s.id, fields: { daysPace: 'boat' } });
    expect(u.item.daysPace).toBe('boat');
    await expect(run('overlay.update', { id: s.id, fields: { daysPace: 'warp' } })).rejects.toThrow(/daysPace/);
    const off = await run('overlay.update', { id: s.id, fields: { daysPace: null } });
    expect(off.item.daysPace).toBeUndefined();
    expect(off.item.days).toBeUndefined();
  });

  it('overlay.update merges fields and orders; overlay.delete; a batch is one step', async () => {
    const res = await batch([
      { name: 'compass.add', args: { x: 100, y: 100 } },
      { name: 'compass.add', args: { x: 300, y: 100 } },
    ]);
    expect(res.ok).toBe(true);
    const [a, b] = res.results.map((r) => (r.result as { id: string }).id);
    const u = await run('overlay.update', { id: a, fields: { rotation: 45, size: 400 }, order: 'front' });
    expect(u.item).toMatchObject({ rotation: 45, size: 400, z: 1 });
    await expect(run('overlay.update', { id: a, fields: { tint: 'x' } })).rejects.toThrow(/rrggbb/);
    expect(await run('overlay.delete', { ids: [b, 'nope'] })).toEqual({ removed: 1 });
    await editor.undo();
    expect(editor.vectorItem('overlays', b)).toBeTruthy();
    await editor.undo(); // update
    await editor.undo(); // the batch
    expect(editor.doc.overlays).toHaveLength(0);
  });
});
