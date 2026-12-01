import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { FRESHWATER_LAYER_ID } from '../document/freshwater';
import { normalizeRivers, riverPoints } from '../document/rivers';
import { migrate } from '../document/migrate';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { addRecordedRiver, redrawRiver, removeRiver, riverAt, riversOf } from './riverEdit';

/** Re-editing a placed river (Plan/11 UI4, ED3a 5). The water is still the same rasteriser - what
 * these pin is that re-drawing lands EXACTLY where laying the same river fresh would, that a
 * crossing river survives its neighbour being re-drawn, and that each of these is one undo step. */

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;

const open = () =>
  Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );

const A = [
  { x: 300, y: 300 },
  { x: 1400, y: 900 },
  { x: 2500, y: 800 },
];
const B = [
  { x: 1200, y: 1600 },
  { x: 1600, y: 600 },
  { x: 2000, y: 200 },
];

const mask = () => editor.raster.get(FRESHWATER_LAYER_ID);
const sum = () => mask()?.checksum() ?? 0;
const labels = () => {
  const h = editor.history.snapshot();
  return h.labels.slice(0, h.cursor);
};

beforeEach(async () => {
  editor = await open();
});

describe('placed rivers', () => {
  it('records what it laid, and undo takes the water AND the record in one step', async () => {
    const before = labels().length;
    const r = await addRecordedRiver(editor, A, { seed: 11, width: 24 });
    await editor.idle();
    expect(r.changed).toBe(true);
    expect(r.id).toBeTruthy();
    expect(riversOf(editor)).toHaveLength(1);
    expect(riverPoints(riversOf(editor)[0])).toEqual(A);
    expect(riversOf(editor)[0].width).toBe(24);
    expect(labels().length).toBe(before + 1);
    expect(labels().at(-1)).toBe('River');
    const laid = sum();
    expect(laid).not.toBe(0);
    await editor.undo();
    expect(sum()).toBe(0);
    expect(riversOf(editor)).toHaveLength(0);
    await editor.redo();
    expect(sum()).toBe(laid);
    expect(riversOf(editor)).toHaveLength(1);
  });

  it('re-drawing a river lands exactly where laying that river fresh would', async () => {
    const wider = await open();
    const r = await addRecordedRiver(editor, A, { seed: 11, width: 24 });
    await editor.idle();
    expect(await redrawRiver(editor, r.id!, { width: 48 })).toBe(true);
    await editor.idle();

    const keep = editor;
    editor = wider;
    await addRecordedRiver(editor, A, { seed: 11, width: 48 });
    await editor.idle();
    const fresh = sum();
    editor = keep;
    expect(sum()).toBe(fresh);
    expect(riversOf(editor)[0].width).toBe(48);
  });

  it('moving a point re-draws the course and is ONE step', async () => {
    const r = await addRecordedRiver(editor, A, { seed: 7 });
    await editor.idle();
    const was = sum();
    const steps = labels().length;
    const points = riversOf(editor)[0].points.slice();
    points[4] = 2600;
    points[5] = 1200;
    expect(await redrawRiver(editor, r.id!, { points })).toBe(true);
    await editor.idle();
    expect(sum()).not.toBe(was);
    expect(labels().length).toBe(steps + 1);
    expect(labels().at(-1)).toBe('Re-draw river');
    await editor.undo();
    expect(sum()).toBe(was);
    expect(riversOf(editor)[0].points[4]).toBe(2500);
  });

  it('a crossing river survives its neighbour being re-drawn and erased', async () => {
    const withBoth = await open();
    const a = await addRecordedRiver(editor, A, { seed: 11, width: 24 });
    await addRecordedRiver(editor, B, { seed: 5, width: 30 });
    await editor.idle();

    // The same two rivers, laid fresh, with A already at its new width.
    const keep = editor;
    editor = withBoth;
    await addRecordedRiver(editor, A, { seed: 11, width: 40 });
    await addRecordedRiver(editor, B, { seed: 5, width: 30 });
    await editor.idle();
    const fresh = sum();
    editor = keep;

    expect(await redrawRiver(editor, a.id!, { width: 40 })).toBe(true);
    await editor.idle();
    expect(sum()).toBe(fresh);

    // ...and erasing A leaves B exactly as B alone would be.
    const bOnly = await open();
    const keep2 = editor;
    editor = bOnly;
    await addRecordedRiver(editor, B, { seed: 5, width: 30 });
    await editor.idle();
    const justB = sum();
    editor = keep2;
    expect(await removeRiver(editor, a.id!)).toBe(true);
    await editor.idle();
    expect(sum()).toBe(justB);
    expect(riversOf(editor)).toHaveLength(1);
  });

  it('erasing is one step and comes back whole', async () => {
    const r = await addRecordedRiver(editor, A, { seed: 3 });
    await editor.idle();
    const laid = sum();
    const steps = labels().length;
    expect(await removeRiver(editor, r.id!)).toBe(true);
    await editor.idle();
    expect(sum()).toBe(0);
    expect(riversOf(editor)).toHaveLength(0);
    expect(labels().length).toBe(steps + 1);
    expect(labels().at(-1)).toBe('Erase river');
    await editor.undo();
    expect(sum()).toBe(laid);
    expect(riversOf(editor)).toHaveLength(1);
  });

  it('a no-op re-draw records nothing', async () => {
    const r = await addRecordedRiver(editor, A, { seed: 3 });
    await editor.idle();
    const steps = labels().length;
    expect(await redrawRiver(editor, r.id!, { width: riversOf(editor)[0].width })).toBe(false);
    await editor.idle();
    expect(labels().length).toBe(steps);
  });

  it('a missing river says so rather than throwing', async () => {
    expect(await redrawRiver(editor, 'nope', { width: 20 })).toBe(false);
    expect(editor.notice?.message).toMatch(/no longer on the map/);
    expect(await removeRiver(editor, 'nope')).toBe(false);
  });

  it('riverAt picks the river under the pointer, and nothing far from one', async () => {
    const r = await addRecordedRiver(editor, A, { seed: 11, width: 24 });
    await editor.idle();
    expect(riverAt(editor, 300, 300, 10)?.id).toBe(r.id);
    expect(riverAt(editor, 1400, 900, 10)?.id).toBe(r.id);
    expect(riverAt(editor, 3900, 1900, 10)).toBeNull();
  });
});

describe('doc.rivers', () => {
  it('is omitted from a map with none, so an older map stays raster-only', () => {
    const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
    expect(doc.rivers).toBeUndefined();
    expect(migrate(JSON.parse(JSON.stringify(doc))).rivers).toBeUndefined();
    // A document saved before rivers were recorded: no key, and migrate adds none.
    expect(migrate({ ...JSON.parse(JSON.stringify(doc)), rivers: [] }).rivers).toBeUndefined();
  });

  it('survives a round trip, and junk is dropped', () => {
    const doc = createDocument({ mode: 'atlas', width: 1024, height: 512 });
    const river = { id: 'rv1', points: [1, 2, 3, 4], width: 20, roughness: 0.25, meander: 10, fadeIn: false, taper: true, seed: 9 };
    const out = migrate({ ...JSON.parse(JSON.stringify(doc)), rivers: [river, { id: 'rv1', points: [0, 0, 1, 1] }, { points: [0, 0, 1, 1] }, { id: 'rv2', points: [1, 2] }, 7] });
    expect(out.rivers).toEqual([river]);
  });

  it('normalizeRivers fills the defaults a half-written record is missing', () => {
    expect(normalizeRivers([{ id: 'rv9', points: [0, 0, 100, 100] }])).toEqual([{ id: 'rv9', points: [0, 0, 100, 100], width: 16, roughness: 0.5, meander: 40, fadeIn: true, taper: true, seed: 1 }]);
    expect(normalizeRivers('nope')).toEqual([]);
  });
});
