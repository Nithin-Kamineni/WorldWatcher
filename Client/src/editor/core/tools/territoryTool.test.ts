import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import type { RegionItem } from '../document/vector';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { createAutomationRegistry, type AutomationHost } from '../automation/index';
import type { CommandRegistry } from '../automation/registry';
import { coastIfReady, loadCoast, setCoastFieldProvider } from '../vector/coastProvider';
import { regionGeometry } from '../vector/geometry';
import { polygonArea } from '../vector/polygon';
import { territoryHiders } from '../vector/regionClip';
import { makeTerritory, moveTerritory, selectedTerritoryId, sortAfterMove, territoryAreaText, TERRITORY_DEFAULTS } from '../vector/regionActions';
import { territoryOverlay } from '../vector/territoryOverlay';
import { vectorDrafts } from '../vector/drafts';
import { registerBuiltinTools } from './builtinTools';
import { TERRITORY_TOOL_ID, startNewTerritory, territoryState } from './territoryTool';
import type { PointerSample } from './types';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

const W = 2048;
const H = 2048;
const CX = 1024;
const CY = 1024;
const R = 600;

let editor: Editor;
let registry: CommandRegistry;
let host: AutomationHost;
let t = 0;

async function open(mode: 'atlas' | 'battlemap') {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode, width: W, height: H }) },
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
}

/** A disc of land (the CPU field path: coverage -> TS JFA, no provider). */
async function paintDisc() {
  const mw = W / 2;
  const mh = H / 2;
  const mask = new Uint8Array(mw * mh);
  for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) if (Math.hypot(2 * i + 1 - CX, 2 * j + 1 - CY) <= R) mask[j * mw + i] = 255;
  await editor.editRaster('land', 'Land', (s) => s.writeRegion(0, 0, mw, mh, mask, 'set'));
}

const run = async (name: string, args: unknown = {}) => {
  const res = await registry.runBatch(host, [{ name, args }]);
  if (!res.ok) throw new Error(res.error);
  return res.results[0].result as Record<string, any>;
};

const sample = (x: number, y: number, o: Partial<PointerSample> = {}): PointerSample => {
  t += 1000; // never a double-click unless a test says so
  return { x, y, sx: x, sy: y, pressure: 0.5, time: t, button: 0, shift: false, alt: false, ctrl: false, ...o };
};
const click = (x: number, y: number, o: Partial<PointerSample> = {}) => {
  const s = sample(x, y, o);
  editor.pointerHover(s);
  editor.pointerDown(s);
  editor.pointerUp(s);
};
const key = (k: string) => editor.activeTool!.onKey!(editor, { key: k, shift: false, alt: false, ctrl: false });
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await editor.idle();
    await new Promise((r) => setTimeout(r, 0));
  }
};
const regions = () => editor.doc.regions as RegionItem[];

beforeEach(async () => {
  await open('atlas');
  editor.setTool(TERRITORY_TOOL_ID);
});

describe('overlap rule', () => {
  it('a territory is hidden by the HIGHER overlapping ones on its layer only', () => {
    const sq = (x: number) => [x, 0, x + 100, 0, x + 100, 100, x, 100];
    const st = { ...TERRITORY_DEFAULTS, smoothing: 0 };
    const low = makeTerritory('L', sq(0), { ...st, sort: 0 }, undefined, 'r1');
    const high = makeTerritory('L', sq(50), { ...st, sort: 2 }, undefined, 'r0');
    const tieHigher = makeTerritory('L', sq(20), st, undefined, 'r2'); // same sort, larger id
    const far = makeTerritory('L', sq(5000), { ...st, sort: 9 }, undefined, 'r3');
    const other = makeTerritory('M', sq(0), { ...st, sort: 9 }, undefined, 'r4');
    const all = [low, high, tieHigher, far, other];
    expect(territoryHiders(low, all).map((r) => r.id)).toEqual(['r0', 'r2']);
    expect(territoryHiders(high, all)).toEqual([]);
    expect(territoryHiders(tieHigher, all).map((r) => r.id)).toEqual(['r0']);
    // Stored polygons are untouched by the rule.
    expect(low.points).toEqual(sq(0));
  });
});

describe('territory tool', () => {
  it('click points, Enter finishes as ONE undo step "Draw territory", selected, with an area', async () => {
    click(100, 100);
    click(500, 100);
    expect(vectorDrafts(editor).region?.points.length).toBeGreaterThanOrEqual(4);
    click(500, 400);
    key('Backspace');
    expect(territoryState(editor).clicks).toHaveLength(2);
    click(400, 500);
    expect(key('Enter')).toBe(true);
    await settle();
    expect(regions()).toHaveLength(1);
    const r = regions()[0];
    expect(r.points).toEqual([100, 100, 500, 100, 400, 500]);
    expect(r).toMatchObject({ colour: TERRITORY_DEFAULTS.colour, borderStyle: TERRITORY_DEFAULTS.borderStyle, borderWidth: TERRITORY_DEFAULTS.borderWidth });
    expect(allLayers(editor.doc).filter((l) => l.kind === 'regions').map((l) => l.name)).toEqual(['Regions']);
    expect(selectedTerritoryId(editor)).toBe(r.id);
    expect(vectorDrafts(editor).region).toBeNull();
    expect(territoryAreaText(editor, r)).toMatch(/² · [\d,.KMB]+ px²$/);
    await editor.undo();
    expect(regions()).toHaveLength(0);
  });

  it('clicking the first point and double-click both finish; Esc cancels', async () => {
    click(100, 100);
    click(300, 100);
    click(300, 300);
    click(101, 101); // the first point
    await settle();
    expect(regions()).toHaveLength(1);
    key('Escape'); // deselect
    click(1000, 1000);
    click(1200, 1000);
    click(1200, 1200);
    const s = sample(1100, 1300);
    editor.pointerDown(s);
    editor.pointerDown({ ...s, time: s.time + 100 }); // double-click
    await settle();
    expect(regions()).toHaveLength(2);
    expect(regions()[1].points).toHaveLength(8);
    key('Escape');
    click(10, 10);
    click(50, 10);
    key('Escape');
    expect(territoryState(editor).clicks).toHaveLength(0);
    expect(regions()).toHaveLength(2);
  });

  it('drag a point of the selected territory = one undo step; Esc mid-drag puts it back; a midpoint inserts, Del removes', async () => {
    click(100, 100);
    click(500, 100);
    click(500, 500);
    key('Enter');
    await settle();
    const id = regions()[0].id;
    editor.pointerDown(sample(500, 100));
    editor.pointerMove(sample(560, 80));
    editor.pointerMove(sample(600, 60));
    editor.pointerUp(sample(600, 60));
    await settle();
    expect(editor.vectorItem('regions', id)!.points.slice(2, 4)).toEqual([600, 60]);
    await editor.undo();
    expect(editor.vectorItem('regions', id)!.points.slice(2, 4)).toEqual([500, 100]);
    // Esc cancels a drag.
    editor.pointerDown(sample(500, 500));
    editor.pointerMove(sample(700, 700));
    key('Escape');
    expect(editor.vectorItem('regions', id)!.points.slice(4, 6)).toEqual([500, 500]);
    // W12: dragging the midpoint "+" of the first edge inserts a point there (and drags it).
    editor.pointerHover(sample(300, 100));
    expect(territoryState(editor).hotMid).toBe(0);
    expect(territoryOverlay(editor).mids.slice(0, 2)).toEqual([300, 100]);
    editor.pointerDown(sample(300, 100));
    editor.pointerMove(sample(300, 40));
    editor.pointerUp(sample(300, 40));
    await settle();
    expect(editor.vectorItem('regions', id)!.points).toEqual([100, 100, 300, 40, 500, 100, 500, 500]);
    expect(editor.history.snapshot().labels).toContain('Add territory point');
    // Del removes the point under the cursor; the whole territory when there is none.
    editor.pointerHover(sample(300, 40));
    expect(territoryState(editor).hot).toBe(1);
    key('Delete');
    await settle();
    expect(editor.vectorItem('regions', id)!.points).toHaveLength(6);
  });

  it('W12: a click INSIDE a territory selects it, empty space draws, Ctrl+click / "+ New" draws inside', async () => {
    // One big territory round the middle of the map.
    click(100, 100);
    click(900, 100);
    click(900, 900);
    click(100, 900);
    key('Enter');
    await settle();
    const [big] = regions();
    key('Escape');
    expect(selectedTerritoryId(editor)).toBeNull();
    // A click inside it selects it instead of starting a new one (D10 = a).
    click(500, 500);
    expect(selectedTerritoryId(editor)).toBe(big.id);
    expect(territoryState(editor).clicks).toHaveLength(0);
    // Clicking it again keeps it; it does not toggle off.
    click(520, 520);
    expect(selectedTerritoryId(editor)).toBe(big.id);
    // Ctrl+click inside it starts a new territory there.
    click(400, 400, { ctrl: true });
    expect(selectedTerritoryId(editor)).toBeNull();
    expect(territoryState(editor).clicks).toHaveLength(1);
    click(600, 400);
    click(600, 600);
    key('Enter');
    await settle();
    expect(regions()).toHaveLength(2);
    // "+ New territory" arms the same thing without a modifier.
    click(500, 500); // selects the one under the cursor
    expect(selectedTerritoryId(editor)).not.toBeNull();
    startNewTerritory(editor);
    expect(selectedTerritoryId(editor)).toBeNull();
    click(450, 450);
    expect(territoryState(editor).clicks).toHaveLength(1);
    key('Escape');
    // Empty space, with nothing selected, still starts a territory.
    click(1800, 1800);
    expect(territoryState(editor).clicks).toHaveLength(1);
    key('Escape');
    // And a click on empty space with one selected deselects it AND starts one. (Which of the
    // two overlapping territories (500, 500) picks is the render order's business, not this
    // test's - `hitTerritory` takes the topmost.)
    click(500, 500);
    expect(selectedTerritoryId(editor)).not.toBeNull();
    click(1900, 1900);
    expect(selectedTerritoryId(editor)).toBeNull();
    expect(territoryState(editor).clicks).toHaveLength(1);
  });

  it('W12: the draft area counts the rubber-band point, so it moves with the cursor', async () => {
    click(0, 0);
    click(400, 0);
    expect(territoryOverlay(editor).draftArea).toBe(0); // two points enclose nothing
    editor.pointerHover(sample(400, 400));
    expect(territoryOverlay(editor).draftArea).toBeCloseTo(80000, 0); // half of 400 x 400
    editor.pointerHover(sample(400, 800));
    expect(territoryOverlay(editor).draftArea).toBeCloseTo(160000, 0);
  });

  it('Shift snaps to the coast and an edge between two snapped points follows it', async () => {
    await paintDisc();
    expect(await loadCoast(editor)).not.toBeNull();
    // East and south of the disc, just off the coast, with Shift; then an inland point.
    click(CX + R + 10, CY, { shift: true });
    click(CX, CY + R + 10, { shift: true });
    click(CX, CY, {});
    key('Enter');
    await settle();
    const r = regions()[0];
    const [ax, ay] = r.points;
    expect(Math.abs(Math.hypot(ax - CX, ay - CY) - R)).toBeLessThan(3);
    // Many points along the coast between the first two.
    expect(r.points.length / 2).toBeGreaterThan(10);
    const quarter = (Math.PI * R * R) / 4;
    expect(polygonArea(r.points)).toBeGreaterThan(quarter * 0.97);
    expect(polygonArea(r.points)).toBeLessThan(quarter * 1.03);
    // Alt turns snapping off.
    key('Escape');
    click(CX + R + 10, CY, { shift: true, alt: true });
    expect(territoryState(editor).clicks[0]).toMatchObject({ x: CX + R + 10, y: CY, snap: null });
  });

  it('snapping uses an installed provider (the scene\'s GPU readback) and is cached per land version', async () => {
    await paintDisc();
    let reads = 0;
    setCoastFieldProvider(editor, {
      read: async () => {
        reads++;
        const w = 64, h = 64, s = 32;
        const data = new Float32Array(w * h);
        for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) data[j * w + i] = Math.hypot((i + 0.5) * s - CX, (j + 0.5) * s - CY) - 300;
        return { data, width: w, height: h, worldPerTexel: s };
      },
    });
    await loadCoast(editor);
    await loadCoast(editor);
    expect(reads).toBe(1);
    expect(coastIfReady(editor)).not.toBeNull();
    click(CX + 310, CY, { shift: true });
    expect(Math.hypot(territoryState(editor).clicks[0].x - CX, territoryState(editor).clicks[0].y - CY)).toBeCloseTo(300, 0);
  });

  it('a battlemap has no coast: Shift does nothing', async () => {
    await open('battlemap');
    editor.setTool(TERRITORY_TOOL_ID);
    click(100, 100, { shift: true });
    await loadCoast(editor);
    expect(territoryState(editor).clicks[0]).toMatchObject({ x: 100, y: 100, snap: null });
  });

  it('changing an option with a territory selected changes it (one step)', async () => {
    click(100, 100);
    click(500, 100);
    click(500, 500);
    key('Enter');
    await settle();
    const id = regions()[0].id;
    const { setTerritoryStyle } = await import('../vector/regionActions');
    await setTerritoryStyle(editor, id, 'borderWidth', 12);
    expect(editor.vectorItem('regions', id)!.borderWidth).toBe(12);
    await editor.undo();
    expect(editor.vectorItem('regions', id)!.borderWidth).toBe(TERRITORY_DEFAULTS.borderWidth);
  });
});

describe('sort order', () => {
  it('forward / backward move past the next overlapping territory; ties break on id', async () => {
    const layer = await editor.addLayer('regions', 'Regions');
    const sq = (x: number) => [x, 0, x + 100, 0, x + 100, 100, x, 100];
    const a = makeTerritory(layer, sq(0), { ...TERRITORY_DEFAULTS, smoothing: 0 }, undefined, 'ra');
    const b = makeTerritory(layer, sq(50), TERRITORY_DEFAULTS, undefined, 'rb');
    const c = makeTerritory(layer, sq(1000), TERRITORY_DEFAULTS, undefined, 'rc'); // far away
    await editor.editVector('regions', 'seed', { put: [a, b, c], remove: [] });
    // a < b by id.
    expect(sortAfterMove(editor, a, 'forward')).toBe(1);
    expect(sortAfterMove(editor, b, 'forward')).toBeNull(); // c doesn't overlap
    await moveTerritory(editor, 'ra', 'forward');
    expect(editor.vectorItem('regions', 'ra')!.sort).toBe(1);
    await moveTerritory(editor, 'ra', 'backward');
    expect(editor.vectorItem('regions', 'ra')!.sort).toBe(-1);
    expect(regionGeometry(editor.vectorItem('regions', 'ra')!).area).toBeCloseTo(10000, 0);
  });
});

describe('territory automation commands', () => {
  it('registers every command and validates', async () => {
    const names = registry.schema().map((c) => c.name);
    for (const n of ['territory.add', 'territory.update', 'territory.remove', 'territory.order', 'territory.list', 'territory.select']) expect(names).toContain(n);
    await expect(registry.runBatch(host, [{ name: 'territory.add', args: { points: [{ x: 0, y: 0 }] } }])).rejects.toThrow();
    await expect(registry.runBatch(host, [{ name: 'territory.add', args: { points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }], borderStyle: 'wavy' } }])).rejects.toThrow();
  });

  it('add / list (area units² and px²) / update / order / select / remove', async () => {
    const a = await run('territory.add', { points: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }], colour: '#aa0000', name: 'Red', smoothing: 0 });
    expect(a.area.px).toBe(20000);
    const u = editor.doc.canvas.units;
    expect(a.area.units).toBeCloseTo(20000 * u.perPixel * u.perPixel, 1);
    expect(a.area.unit).toBe(`${u.name}²`);
    const b = await run('territory.add', { points: [{ x: 100, y: 0 }, { x: 300, y: 0 }, { x: 300, y: 100 }, { x: 100, y: 100 }], colour: '#0000aa', sort: 1 });
    let list = await run('territory.list', { withPoints: true });
    expect(list.total).toBe(2);
    expect(list.territories[0].points).toHaveLength(4);
    await run('territory.update', { id: a.id, borderStyle: 'gradient', name: '' });
    expect(editor.vectorItem('regions', a.id)).toMatchObject({ borderStyle: 'gradient' });
    expect(editor.vectorItem('regions', a.id)!.name).toBeUndefined();
    const ordered = await run('territory.order', { id: a.id, move: 'front' });
    list = await run('territory.list');
    expect(list.territories.map((x: { id: string }) => x.id)).toEqual([b.id, a.id]);
    expect(ordered.sort).toBe(2);
    expect((await run('territory.select', { id: b.id })).selected).toBe(b.id);
    expect((await run('territory.remove', { ids: [a.id, 'nope'] })).removed).toBe(1);
    await expect(run('territory.update', { id: 'nope', colour: '#000000' })).rejects.toThrow(/No territory/);
  });

  it('territory.add with coastSnap follows the coast (CPU field), and fails without one', async () => {
    await paintDisc();
    const res = await run('territory.add', { points: [{ x: CX + R + 20, y: CY }, { x: CX, y: CY - R - 20 }, { x: CX, y: CY }], coastSnap: true, smoothing: 0 });
    expect(res.snapped).toBe(2);
    const r = editor.vectorItem('regions', res.id)!;
    const quarter = (Math.PI * R * R) / 4;
    expect(polygonArea(r.points)).toBeGreaterThan(quarter * 0.97);
    // Every point but the inland corner lies on the coast.
    for (let i = 0; i < r.points.length - 2; i += 2) expect(Math.abs(Math.hypot(r.points[i] - CX, r.points[i + 1] - CY) - R)).toBeLessThan(3);
    await open('battlemap');
    await expect(run('territory.add', { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }], coastSnap: true })).rejects.toThrow(/no coastline/);
  });
});
