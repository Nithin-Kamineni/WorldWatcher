import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { clearMeasure, measureReadout, measureState, measureTool, setMeasurePoints } from '../tools/measureTool';
import { gridNudgeDelta } from '../objects/objectActions';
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
let uploads: string[];

async function open(mode: 'atlas' | 'battlemap') {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument(mode === 'atlas' ? { mode, width: 2048, height: 1024 } : { mode, width: 1400, height: 1400, pxPerSquare: 140, feetPerSquare: 5 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 64 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
}

beforeEach(async () => {
  await open('atlas');
  registry = createAutomationRegistry();
  uploads = [];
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
    uploadImage: async (source) => {
      uploads.push(source);
      return { assetId: 'asset-up', width: 400, height: 200 };
    },
  };
});

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};

describe('grid automation', () => {
  it('registers each grid / measure / trace command once', () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['grid.get', 'grid.set', 'grid.toggle', 'grid.cellAt', 'measure.distance', 'measure.area', 'trace.list', 'trace.add', 'trace.update', 'trace.remove']) expect(names.filter((x) => x === n)).toHaveLength(1);
  });

  it('grid.toggle shows a flat hex grid on an atlas, then hides it; each one undo step', async () => {
    expect((await run('grid.get')).drawn).toBe(false);
    const r = await run('grid.toggle');
    expect(r.drawn).toBe(true);
    expect(editor.doc.canvas.grid).toMatchObject({ kind: 'hex', hexOrientation: 'flat', visible: true });
    await run('grid.toggle');
    expect(editor.doc.canvas.grid.visible).toBe(false);
    await editor.undo();
    expect(editor.doc.canvas.grid.visible).toBe(true);
    await editor.undo();
    expect(editor.doc.canvas.grid.kind).toBe('none');
  });

  it('grid.set changes any fields (clamped) as one step and reports cells', async () => {
    const r = await run('grid.set', { kind: 'hex', hexOrientation: 'pointed', pxPerSquare: 100, colour: '#336699', opacity: 0.6, lineWidth: 2, offsetX: 5, aboveObjects: false, exported: false, visible: true });
    expect(r.grid).toMatchObject({ kind: 'hex', hexOrientation: 'pointed', pxPerSquare: 100, colour: '#336699', opacity: 0.6, offsetX: 5, aboveObjects: false, exported: false });
    expect(editor.history.snapshot().labels.slice(-1)[0]).toBe('Change grid type (via automation)');
    expect((await run('grid.cellAt', { x: 55, y: 40 })).cell).toBe('hex A1');
    await editor.undo();
    expect(editor.doc.canvas.grid.kind).toBe('none');
    await expect(registry.runBatch(host, [{ name: 'grid.set', args: { kind: 'triangle' } }])).rejects.toThrow(/must be one of/);
    await expect(run('grid.set', {})).rejects.toThrow(/at least one/);
  });
});

describe('measure automation', () => {
  it('measure.distance / area use the open map units', async () => {
    const d = await run('measure.distance', { points: [{ x: 0, y: 0 }, { x: 300, y: 400 }] });
    expect(d.units).toBe(250); // 500 px x 0.5 mi
    expect(d.text).toBe('250 mi');
    const a = await run('measure.area', { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }] });
    expect(a.units2).toBe(1250);
    // Nothing written.
    expect(editor.history.snapshot().labels).toHaveLength(0);
  });

  it('works without a map when given units', async () => {
    const none: AutomationHost = { ...host, editor: () => null };
    const res = await registry.runBatch(none, [{ name: 'measure.distance', args: { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], perPixel: 2, unit: 'km' } }]);
    expect(res.ok).toBe(true);
    expect((res.results[0].result as { units: number }).units).toBe(20);
  });

  it('battlemap: feet and squares', async () => {
    await open('battlemap');
    const d = await run('measure.distance', { points: [{ x: 70, y: 70 }, { x: 70 + 140 * 6, y: 70 }] });
    expect(d.text).toBe('30 ft · 6 sq');
    expect(d.cells).toBe(6);
  });
});

describe('trace automation', () => {
  it('trace.add uploads a URL, fits the canvas, adds an Overlays layer; update / remove are one step each', async () => {
    const r = await run('trace.add', { url: 'data:image/png;base64,AAAA' });
    expect(uploads).toHaveLength(1);
    expect(r).toMatchObject({ assetId: 'asset-up', cx: 1024, cy: 512, opacity: 0.5, above: false });
    expect(r.scale).toBeCloseTo(Math.min(2048 / 400, 1024 / 200), 9);
    const id = r.id as string;
    const layer = editor.doc.groups.flatMap((g) => g.layers).find((l) => l.kind === 'overlays');
    expect(layer).toBeTruthy();
    const u = await run('trace.update', { id, opacity: 1, rotation: 90, blend: 'multiply', above: true, locked: true, cx: 10 });
    expect(u).toMatchObject({ opacity: 1, blend: 'multiply', above: true, locked: true, cx: 10 });
    expect(u.rotation).toBeCloseTo(90, 9);
    await editor.undo();
    expect((await run('trace.list')).traces).toEqual([expect.objectContaining({ id, opacity: 0.5, blend: 'normal', above: false })]);
    await run('trace.remove', { id });
    expect((await run('trace.list')).traces).toEqual([]);
    await editor.undo();
    expect(((await run('trace.list')).traces as unknown[]).length).toBe(1);
  });

  it('trace.add with an assetId needs no upload; errors are clear', async () => {
    const r = await run('trace.add', { assetId: 'a1', scale: 2, cx: 5, cy: 6 });
    expect(r).toMatchObject({ assetId: 'a1', scale: 2, cx: 5, cy: 6 });
    expect(uploads).toHaveLength(0);
    await expect(run('trace.add', {})).rejects.toThrow(/assetId or url/);
    await expect(run('trace.update', { id: 'nope', opacity: 1 })).rejects.toThrow(/No trace/);
  });
});

describe('measure tool and hex nudge', () => {
  it('click, click, Enter measures; Esc clears; nothing touches the document', async () => {
    const tool = measureTool();
    editor.setTool('measure');
    const s = (x: number, y: number, time: number) => ({ x, y, sx: x, sy: y, pressure: 0.5, time, button: 0, shift: false, alt: false, ctrl: false });
    const before = editor.doc;
    tool.onDown!(editor, s(0, 0, 0));
    tool.onUp!(editor, s(0, 0, 10));
    tool.onHover!(editor, s(600, 800, 500));
    expect(measureReadout(editor)!.distance).toBe('500 mi');
    tool.onDown!(editor, s(600, 800, 1000));
    tool.onUp!(editor, s(600, 800, 1010));
    expect(tool.onKey!(editor, { key: 'Enter', shift: false, alt: false, ctrl: false })).toBe(true);
    expect(measureState(editor).done).toBe(true);
    expect(measureReadout(editor)!.units).toBe(500);
    // Area mode closes the polygon.
    editor.setToolOptions('measure', { area: 1 });
    setMeasurePoints(editor, [0, 0, 100, 0, 100, 100], true);
    expect(measureReadout(editor)!.area2).toBe(1250);
    expect(tool.onKey!(editor, { key: 'Escape', shift: false, alt: false, ctrl: false })).toBe(true);
    expect(measureState(editor).points).toEqual([]);
    clearMeasure(editor);
    expect(editor.doc).toBe(before);
    expect(editor.history.snapshot().labels).toHaveLength(0);
  });

  it('a drag is one straight leg', () => {
    const tool = measureTool();
    const s = (x: number, y: number) => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button: 0, shift: false, alt: false, ctrl: false });
    tool.onDown!(editor, s(0, 0));
    tool.onMove!(editor, s(50, 0));
    tool.onUp!(editor, s(100, 0));
    expect(measureState(editor).points).toEqual([0, 0, 100, 0]);
    expect(measureState(editor).done).toBe(true);
  });

  it('Ctrl+arrow nudges one hex on a hex grid', async () => {
    await run('grid.set', { kind: 'hex', hexOrientation: 'pointed', pxPerSquare: 100, visible: true });
    const d = gridNudgeDelta(editor, 1, 0);
    expect(d.x).toBeCloseTo(100, 9);
    expect(d.y).toBeCloseTo(0, 9);
    const up = gridNudgeDelta(editor, 0, -1);
    expect(Math.hypot(up.x, up.y)).toBeCloseTo(100, 9);
  });
});
