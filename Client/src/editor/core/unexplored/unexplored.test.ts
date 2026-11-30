import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { migrate } from '../document/migrate';
import type { MapProjectDoc } from '../document/types';
import {
  documentHasUnexplored,
  ensureUnexploredLayer,
  findUnexploredLayer,
  maskSampler,
  requestStartUnexplored,
  UNEXPLORED_LAYER_ID,
  unexploredFraction,
  unexploredParams,
} from '../document/unexplored';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { UNEXPLORED_HIDE_TOOL_ID, UNEXPLORED_REVEAL_TOOL_ID } from '../tools/unexploredTools';
import type { PointerSample } from '../tools/types';
import { renderKeys } from '../atlas/renderKey';
import { playerDocument } from '../atlas/visibility';
import { buildDetailDocument, resampledRasterIds, resampleJobFor } from '../atlas/detailMap';
import { resampleTiles } from '../atlas/detailResample';
import { editUnexplored, hideArea, revealArea, setUnexploredLook, setUnexploredPreview, unexploredUi } from './unexploredActions';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let journal: MemoryJournalStore;
let editor: Editor;
let baseDoc: MapProjectDoc;

async function open(doc: MapProjectDoc, store = new MemoryJournalStore(), id = 'p1'): Promise<Editor> {
  const ed = await Editor.open(
    { id, name: 'Map', revision: 1, document: doc },
    { api, codec: syncCodec, journalStore: store, spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(ed);
  return ed;
}

const store = () => editor.raster.get(UNEXPLORED_LAYER_ID);
const sum = () => store()?.checksum() ?? 0;
const steps = () => editor.history.snapshot().labels.slice(0, editor.history.snapshot().cursor);

beforeEach(async () => {
  journal = new MemoryJournalStore();
  baseDoc = createDocument({ mode: 'atlas', width: 4096, height: 2048 });
  editor = await open(baseDoc, journal);
});

describe('the Unexplored layer (document)', () => {
  it('is added on first use as a journaled write, not an undo step; fixed id, first in the overlay group, 1:4', async () => {
    expect(findUnexploredLayer(editor.doc)).toBeUndefined();
    expect(await ensureUnexploredLayer(editor)).toBe(UNEXPLORED_LAYER_ID);
    const overlay = editor.doc.groups.find((g) => g.id === 'overlay')!;
    expect(overlay.layers[0]).toMatchObject({ id: UNEXPLORED_LAYER_ID, kind: 'unexplored', gmOnly: false });
    expect(editor.history.snapshot().labels).toEqual([]);
    expect(editor.rasterFor(UNEXPLORED_LAYER_ID).scale).toBe(editor.doc.raster.scale / 2);
    // Twice is once.
    await ensureUnexploredLayer(editor);
    expect(editor.doc.groups.flatMap((g) => g.layers).filter((l) => l.kind === 'unexplored')).toHaveLength(1);
  });

  it('battlemaps never get one', async () => {
    const bm = await open(createDocument({ mode: 'battlemap', width: 2048, height: 2048 }));
    expect(await ensureUnexploredLayer(bm)).toBeNull();
    expect((await hideArea(bm, { kind: 'all' })).changed).toBe(false);
  });

  it('migrate forces the fixed id and keeps one; params default sensibly', () => {
    const doc = migrate({ ...baseDoc, groups: [...baseDoc.groups.filter((g) => g.id !== 'overlay'), { id: 'overlay', layers: [{ id: 'x', kind: 'unexplored', params: { style: 'nope', edge: 7 } }, { id: 'y', kind: 'unexplored' }] }] });
    const ls = doc.groups.flatMap((g) => g.layers).filter((l) => l.kind === 'unexplored');
    expect(ls.map((l) => l.id)).toEqual([UNEXPLORED_LAYER_ID]);
    expect(unexploredParams(ls[0])).toEqual({ style: 'parchment', edge: 1, gmOpacity: 0.55 });
    expect(migrate(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
  });
});

describe('Unexplored actions: one undo step each', () => {
  it('hide everything / reveal a rect / reveal a territory / hide a polygon / reveal everything', async () => {
    expect((await hideArea(editor, { kind: 'all' })).changed).toBe(true);
    expect(steps()).toEqual(['Hide everything']);
    const all = sum();
    expect(unexploredFraction(store()!)).toBe(1);

    expect((await revealArea(editor, { kind: 'rect', x: 100, y: 100, width: 800, height: 600 })).changed).toBe(true);
    const sampler = maskSampler(store()!);
    expect(sampler(500, 400)).toBe(false);
    expect(sampler(2000, 1000)).toBe(true);

    // A territory: its smoothed outline is revealed.
    const regionsLayer = await editor.addLayer('regions', 'Kingdoms');
    await editor.editVector('regions', 'Add territory', { put: [{ id: 'r1', layer: regionsLayer, points: [2000, 600, 2800, 600, 2800, 1400, 2000, 1400], name: 'Aldmark', colour: '#b03a2e', borderWidth: 4, borderStyle: 'solid', innerOpacity: 0.25 }], remove: [] });
    expect((await revealArea(editor, { kind: 'territory', id: 'r1' })).changed).toBe(true);
    expect(maskSampler(store()!)(2400, 1000)).toBe(false);
    expect(maskSampler(store()!)(3500, 1000)).toBe(true);

    expect((await hideArea(editor, { kind: 'polygon', points: [{ x: 2300, y: 900 }, { x: 2500, y: 900 }, { x: 2400, y: 1100 }] })).changed).toBe(true);
    expect(maskSampler(store()!)(2400, 960)).toBe(true);

    expect(steps().filter((l) => /^(Hide|Reveal)/.test(l))).toEqual(['Hide everything', 'Reveal area', 'Reveal Aldmark', 'Hide area']);

    expect((await revealArea(editor, { kind: 'all' })).changed).toBe(true);
    expect(store()!.tileCount).toBe(0);
    // Each one undoes on its own.
    await editor.undo();
    expect(maskSampler(store()!)(2400, 960)).toBe(true);
    await editor.undo(); // hide polygon
    await editor.undo(); // reveal Aldmark
    expect(maskSampler(store()!)(2400, 1000)).toBe(true);
    await editor.undo(); // add territory
    await editor.undo(); // add regions layer
    await editor.undo(); // reveal rect
    expect(sum()).toBe(all);
    await editor.undo(); // hide everything
    expect(store()!.tileCount).toBe(0);
    // The layer itself stays (infrastructure, not an undo step).
    expect(findUnexploredLayer(editor.doc)).toBeDefined();
  });

  it('nothing to reveal on a map with no blackout: no layer, no step', async () => {
    const r = await revealArea(editor, { kind: 'all' });
    expect(r.changed).toBe(false);
    expect(findUnexploredLayer(editor.doc)).toBeUndefined();
    expect(editor.history.snapshot().labels).toEqual([]);
  });

  it('reveal selection uses the lasso; refuses without one', async () => {
    await hideArea(editor, { kind: 'all' });
    expect((await revealArea(editor, { kind: 'selection' })).changed).toBe(false);
    editor.selection.set([[{ x: 100, y: 100 }, { x: 600, y: 100 }, { x: 600, y: 600 }, { x: 100, y: 600 }]]);
    expect((await revealArea(editor, { kind: 'selection' })).changed).toBe(true);
    expect(steps().at(-1)).toBe('Reveal selection');
    expect(maskSampler(store()!)(300, 300)).toBe(false);
  });

  it('the brushes: F reveals, Shift+F hides, one step per stroke', async () => {
    const s = (x: number, y: number): PointerSample => ({ x, y, sx: x, sy: y, pressure: 1, pointerType: 'mouse', time: 0, button: 0, shift: false, alt: false, ctrl: false });
    editor.setTool(UNEXPLORED_HIDE_TOOL_ID);
    editor.setToolOptions(UNEXPLORED_HIDE_TOOL_ID, { size: 400, softness: 0.2 });
    editor.pointerDown(s(1000, 1000));
    editor.pointerMove(s(1600, 1000));
    editor.pointerUp(s(1600, 1000));
    await editor.idle();
    expect(steps()).toEqual(['Hide (unexplored)']);
    expect(maskSampler(store()!)(1300, 1000)).toBe(true);
    editor.setTool(UNEXPLORED_REVEAL_TOOL_ID);
    editor.pointerDown(s(1300, 1000));
    editor.pointerUp(s(1300, 1000));
    await editor.idle();
    expect(steps()).toEqual(['Hide (unexplored)', 'Reveal']);
    expect(maskSampler(store()!)(1300, 1000)).toBe(false);
    expect(maskSampler(store()!)(1050, 1000)).toBe(true);
  });

  it('look changes are one step; preview is view state only', async () => {
    expect((await setUnexploredLook(editor, { style: 'mist', edge: 0.2, label: 'Terra incognita' })).changed).toBe(true);
    expect(unexploredParams(findUnexploredLayer(editor.doc))).toEqual({ style: 'mist', edge: 0.2, gmOpacity: 0.55, label: 'Terra incognita' });
    expect(steps()).toEqual(['Unexplored look']);
    expect((await setUnexploredLook(editor, { style: 'mist' })).changed).toBe(false);
    await setUnexploredLook(editor, { label: '' });
    expect(findUnexploredLayer(editor.doc)!.params.label).toBeUndefined();
    setUnexploredPreview(editor, true);
    expect(unexploredUi(editor).preview).toBe(true);
    expect(steps()).toHaveLength(2);
  });

  it('is journaled: replay from the ORIGINAL document reproduces the layer and the bytes exactly', async () => {
    await hideArea(editor, { kind: 'all' });
    await revealArea(editor, { kind: 'rect', x: 0, y: 0, width: 1500, height: 900 });
    await hideArea(editor, { kind: 'polygon', points: [{ x: 200, y: 200 }, { x: 700, y: 250 }, { x: 400, y: 700 }] });
    await editUnexplored(editor, true, { kind: 'rect', x: 3000, y: 1500, width: 400, height: 300 });
    await editor.idle();
    const expected = sum();
    const again = await open(baseDoc, journal);
    await again.recover();
    expect(findUnexploredLayer(again.doc)?.id).toBe(UNEXPLORED_LAYER_ID);
    expect(again.raster.get(UNEXPLORED_LAYER_ID)!.checksum()).toBe(expected);
  });

  it('the guard puts the layer back when an undo of an older overlay edit drops it', async () => {
    await editor.addLayer('pins', 'Cities'); // an overlay-group edit made BEFORE the layer exists
    await hideArea(editor, { kind: 'rect', x: 0, y: 0, width: 1000, height: 1000 });
    await editor.undo(); // the hide
    await editor.redo();
    // Undo the pin group: its "before" layer list has no Unexplored layer.
    const labels = editor.history.snapshot().labels;
    expect(labels).toEqual(['Add layer "Cities"', 'Hide area']);
    await editor.undo();
    await editor.undo();
    await editor.redo(); // the pin group again (its after-list lacks the layer too)
    await editor.redo(); // the hide: tiles are back
    await new Promise((r) => setTimeout(r, 0));
    expect(store()!.tileCount).toBeGreaterThan(0);
    expect(findUnexploredLayer(editor.doc)?.id).toBe(UNEXPLORED_LAYER_ID);
  });

  it('New Map\'s "Start with everything unexplored" hides the map once on open', async () => {
    requestStartUnexplored('p-new');
    const ed = await open(createDocument({ mode: 'atlas', width: 2048, height: 1024 }), new MemoryJournalStore(), 'p-new');
    await ed.idle();
    await new Promise((r) => setTimeout(r, 0));
    await ed.idle();
    expect(unexploredFraction(ed.raster.get(UNEXPLORED_LAYER_ID)!)).toBe(1);
    const again = await open(createDocument({ mode: 'atlas', width: 2048, height: 1024 }), new MemoryJournalStore(), 'p-new');
    await again.idle();
    expect(findUnexploredLayer(again.doc)).toBeUndefined();
  });
});

describe('player rules on the live document (GLB2)', () => {
  it('render keys: a hidden pixel forces the split; the GM key ignores the blackout, the player key follows the mask and style (not the veil)', async () => {
    const save = async () => {
      await editor.save();
      return renderKeys(editor.doc);
    };
    const k0 = await save();
    expect(k0.split).toBe(false);
    await ensureUnexploredLayer(editor);
    const k1 = await save();
    expect(k1).toEqual(k0); // an empty layer changes no picture
    await hideArea(editor, { kind: 'rect', x: 0, y: 0, width: 2000, height: 2000 });
    const k2 = await save();
    expect(documentHasUnexplored(editor.doc)).toBe(true);
    expect(k2.split).toBe(true);
    expect(k2.gm).toBe(k0.gm);
    expect(k2.player).not.toBe(k0.player);
    await setUnexploredLook(editor, { gmOpacity: 0.3 });
    expect((await save()).player).toBe(k2.player);
    await setUnexploredLook(editor, { style: 'black' });
    const k3 = await save();
    expect(k3.player).not.toBe(k2.player);
    expect(k3.gm).toBe(k0.gm);
    // A GM-only flag on the blackout changes nothing for players (it is never hidden).
    await editor.setLayer(UNEXPLORED_LAYER_ID, { gmOnly: true });
    expect((await save()).player).toBe(k3.player);
  });

  it('playerDocument with the live mask drops a pin under it', async () => {
    const pinLayer = await editor.addLayer('pins', 'Cities');
    await editor.editVector('pins', 'Add pins', {
      put: [
        { id: 'n1', layer: pinLayer, x: 500, y: 500 },
        { id: 'n2', layer: pinLayer, x: 3000, y: 1500 },
      ],
      remove: [],
    });
    await hideArea(editor, { kind: 'rect', x: 2048, y: 0, width: 2048, height: 2048 });
    const out = playerDocument(editor.doc, { isUnexplored: maskSampler(store()!) });
    expect(out.pins.map((p) => p.id)).toEqual(['n1']);
    expect(out.groups.flatMap((g) => g.layers).some((l) => l.id === UNEXPLORED_LAYER_ID)).toBe(true);
  });
});

describe('detail maps inherit the blackout (GLB2)', () => {
  it('the child keeps the layer (same id) and its mask is resampled at 1:4', async () => {
    await hideArea(editor, { kind: 'rect', x: 2048, y: 0, width: 2048, height: 2048 });
    await editor.save();
    const parent = editor.doc;
    const rect = { x: 1024, y: 512, width: 2048, height: 1024 };
    const plan = buildDetailDocument(parent, 'p-parent', rect, '2x');
    expect(findUnexploredLayer(plan.doc)?.id).toBe(UNEXPLORED_LAYER_ID);
    const rids = resampledRasterIds(parent, editor.raster.keys());
    const u = rids.find((r) => r.rasterId === UNEXPLORED_LAYER_ID)!;
    expect(u).toBeDefined();
    const tiles = new Map(store()!.entries());
    const job = resampleJobFor(parent, u.layer, rect, plan.child, tiles);
    expect(job.source.maskWidth).toBe(1024); // 4096 x 1:4
    expect(job.target.dstWidth).toBe(plan.child.width / 4);
    const out = resampleTiles(job);
    // The child's right half (parent x >= 2048) is unexplored, its left half explored.
    const child = await open(plan.doc, new MemoryJournalStore(), 'p-child');
    const cs = child.rasterFor(UNEXPLORED_LAYER_ID);
    for (const [k, t] of out) cs.putTile(k, t);
    const smp = maskSampler(cs);
    expect(smp(plan.child.width * 0.75, plan.child.height / 2)).toBe(true);
    expect(smp(plan.child.width * 0.25, plan.child.height / 2)).toBe(false);
  });
});
