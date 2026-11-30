import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { hashObjects } from '../scatter/placement';
import { registerBuiltinTools } from '../tools/builtinTools';
import { SCATTER_TOOL_ID } from '../tools/scatterTool';
import { AREA_FILL_TOOL_ID } from '../tools/scatterTool';
import type { PointerSample } from '../tools/types';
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
let layer: string;

async function open(mode: 'atlas' | 'battlemap' = 'atlas'): Promise<Editor> {
  const ed = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode, width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  ed.assets = new StaticAssetCatalog([testAsset('pine'), testAsset('oak', { width: 96, height: 96 }), testAsset('peak', { category: 'mountains', width: 128 })]);
  return ed;
}

beforeEach(async () => {
  editor = await open();
  layer = await editor.addLayer('stamps', 'Trees');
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

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, unknown>;
};
const labels = () => {
  const h = editor.history.snapshot();
  return h.labels.slice(0, h.cursor);
};
const sample = (x: number, y: number, over: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button: 0, shift: false, alt: false, ctrl: false, ...over });

function minDistance(objs: ReadonlyArray<{ x: number; y: number }>): number {
  let best = Infinity;
  for (let i = 0; i < objs.length; i++) for (let j = i + 1; j < objs.length; j++) best = Math.min(best, Math.hypot(objs[i].x - objs[j].x, objs[i].y - objs[j].y));
  return best;
}

describe('scatter commands and tools', () => {
  it('registers the documented names and the tools', () => {
    for (const n of ['scatter.stroke', 'scatter.fill', 'scatter.preview', 'scatter.status']) expect(registry.has(n)).toBe(true);
    expect(editor.tools.get(SCATTER_TOOL_ID)?.hotkey).toBe('T');
    expect(editor.tools.get(AREA_FILL_TOOL_ID)?.hotkey).toBe('Shift+T');
  });

  it('scatter.fill: one undo step, deterministic ids, spacing kept, filling twice adds nothing', async () => {
    const poly = [
      { x: 200, y: 200 },
      { x: 1400, y: 260 },
      { x: 1200, y: 1300 },
      { x: 260, y: 1100 },
    ];
    const res = await run('scatter.fill', { region: 'polygon', polygon: poly, assets: ['pine', 'oak'], seed: 42 });
    expect(res.changed).toBe(true);
    const n = res.placed as number;
    expect(n).toBeGreaterThan(300);
    expect(labels().at(-1)).toMatch(new RegExp(`^Scatter ${n.toLocaleString('en-US')} trees`));
    const objs = editor.objectsOf(layer);
    expect(objs.length).toBe(n);
    // spacing = mean footprint (64, 96 -> 80) x 0.5 = 40 px.
    expect(res.spacing).toBe(40);
    expect(minDistance(objs)).toBeGreaterThanOrEqual(40 - 1e-9);
    expect(new Set(objs.map((o) => o.asset))).toEqual(new Set(['pine', 'oak']));
    const hash = hashObjects(objs);
    const again = await run('scatter.fill', { region: 'polygon', polygon: poly, assets: ['pine', 'oak'], seed: 42 });
    expect(again.placed).toBe(0);
    await run('history.undo');
    expect(editor.objectsOf(layer).length).toBe(0);
    await run('history.redo');
    expect(hashObjects(editor.objectsOf(layer))).toBe(hash);
    // The preview counts the same set on an empty layer.
    await run('history.undo');
    const pre = await run('scatter.preview', { region: 'polygon', polygon: poly, assets: ['pine', 'oak'], seed: 42 });
    expect(pre.placed).toBe(n);
    expect(editor.objectsOf(layer).length).toBe(0);
  });

  it('scatter.fill on land / water / connected follows the land mask', async () => {
    // Land: the left half (mask px < 1024 at scale 0.5 = world x < 2048).
    await run('land.paint', { points: [{ x: 600, y: 1000 }, { x: 1400, y: 1000 }], size: 900 });
    const land = editor.rasterFor('land');
    const onLand = await run('scatter.fill', { region: 'land', assets: ['peak'], seed: 1 });
    expect(onLand.placed as number).toBeGreaterThan(20);
    for (const o of editor.objectsOf(layer)) expect(land.sample(o.x, o.y)).toBeGreaterThanOrEqual(128);
    await run('history.undo');
    const conn = await run('scatter.fill', { region: 'connected', at: { x: 1000, y: 1000 }, assets: ['peak'], seed: 1 });
    expect(Math.abs((conn.placed as number) - (onLand.placed as number))).toBeLessThanOrEqual((onLand.placed as number) * 0.05);
    await run('history.undo');
    await run('scatter.fill', { region: 'water', assets: ['peak'], seed: 1, density: 0.2 });
    for (const o of editor.objectsOf(layer)) expect(land.sample(o.x, o.y)).toBeLessThan(128);
    expect(labels().at(-1)).toMatch(/mountains/);
  });

  it('scatter.stroke = the brush: one step, spacing respected against existing objects, erase', async () => {
    editor.palette.set(['pine']);
    const pts = Array.from({ length: 30 }, (_, i) => ({ x: 300 + i * 40, y: 800 + Math.round(Math.sin(i / 3) * 100) }));
    const r1 = await run('scatter.stroke', { points: pts, size: 300, spray: true, seed: 5 });
    expect(r1.placed as number).toBeGreaterThan(50);
    expect(labels().at(-1)).toBe(`Scatter ${r1.placed} trees (via automation)`);
    const r2 = await run('scatter.stroke', { points: pts, size: 300, spray: true, seed: 6 });
    const all = editor.objectsOf(layer);
    expect(all.length).toBe((r1.placed as number) + (r2.placed as number));
    expect(minDistance(all)).toBeGreaterThanOrEqual(32 - 1e-9);
    // The tool driven by pointer samples places the same set as the command.
    const viaCmd = hashObjects(editor.objectsOf(layer));
    await run('history.undo');
    await run('history.undo');
    editor.setTool(SCATTER_TOOL_ID);
    editor.setToolOptions(SCATTER_TOOL_ID, { size: 300, seed: 5, spray: 1 });
    editor.pointerDown(sample(pts[0].x, pts[0].y));
    for (const p of pts.slice(1)) editor.pointerMove(sample(p.x, p.y));
    editor.pointerUp(sample(pts.at(-1)!.x, pts.at(-1)!.y));
    await new Promise((r) => setTimeout(r, 0));
    expect(editor.objectsOf(layer).length).toBe(r1.placed);
    await run('scatter.stroke', { points: pts, size: 300, spray: true, seed: 6 });
    expect(hashObjects(editor.objectsOf(layer))).toBe(viaCmd);
    const er = await run('scatter.stroke', { points: pts, size: 300, spray: true, erase: true });
    expect(er.removed as number).toBeGreaterThan(0);
    expect(editor.objectsOf(layer).length).toBe(all.length - (er.removed as number));
  });

  it('spray off lays one symbol per spacing along the path', async () => {
    const r = await run('scatter.stroke', { points: [{ x: 100, y: 500 }, { x: 1100, y: 500 }], spray: false, assets: ['pine'] });
    // 1000 px at 32 px spacing (rate 1): ~31 symbols.
    expect(r.placed as number).toBeGreaterThanOrEqual(28);
    expect(r.placed as number).toBeLessThanOrEqual(33);
  });

  it('brush dabs stay inside the main-thread budget (200 trees/s needs far less)', async () => {
    editor.palette.set(['pine']);
    // [size, spacing, ms/dab budget]: the default brush (measured ~0.4 ms/dab alone), and a worst
    // case (2048 px brush, 6 px spacing, rate 4: ~180 new objects per dab, measured ~4.5 ms, most
    // of it the object index + journal). Best of 3, so a busy test machine doesn't flake it.
    for (const [size, spacing, budget] of [
      [256, 0.5, 4],
      [2048, 0.1, 12],
    ]) {
      const pts = Array.from({ length: 40 }, (_, i) => ({ x: 200 + i * 80, y: 1000 }));
      // Dabs every quarter radius along 3120 px.
      const dabs = Math.ceil(3120 / ((size / 2) * 0.25)) + 1;
      let best = Infinity;
      for (let k = 0; k < 3; k++) {
        const t0 = performance.now();
        const r = await run('scatter.stroke', { points: pts, size, spray: true, spacing, rate: 4 });
        best = Math.min(best, (performance.now() - t0) / dabs);
        expect(r.placed as number).toBeGreaterThan(0);
        await run('history.undo');
      }
      expect(best).toBeLessThan(budget);
    }
  });

  it('refuses without assets; with assets and no stamps layer it adds "Symbols" (AU6)', async () => {
    await expect(run('scatter.fill', { region: 'all' })).rejects.toThrow(/stamps|Pick/);
    const other = await open();
    host.editor = () => other;
    expect(other.doc.groups.flatMap((g) => g.layers).some((l) => l.kind === 'stamps')).toBe(false);
    await run('scatter.fill', { region: 'all', assets: ['pine'] }).catch(() => undefined);
    expect(other.doc.groups.flatMap((g) => g.layers).filter((l) => l.kind === 'stamps').map((l) => l.name)).toEqual(['Symbols']);
  });

  it('the area fill tool: drag a lasso, click a land patch', async () => {
    editor.palette.set(['oak']);
    editor.setTool(AREA_FILL_TOOL_ID);
    editor.pointerDown(sample(100, 100));
    for (const [x, y] of [
      [600, 100],
      [600, 600],
      [100, 600],
      [100, 110],
    ])
      editor.pointerMove(sample(x, y));
    editor.pointerUp(sample(100, 110));
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const objs = editor.objectsOf(layer);
    expect(objs.length).toBeGreaterThan(50);
    for (const o of objs) expect(o.x >= 100 && o.x <= 600 && o.y >= 100 && o.y <= 600).toBe(true);
    expect(editor.selection.draft).toBeNull();
  });
});
