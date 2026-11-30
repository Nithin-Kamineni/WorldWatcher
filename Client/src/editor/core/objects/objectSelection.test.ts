import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { StaticAssetCatalog, testAsset } from '../assets/types';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import type { PlacedObject } from '../document/objects';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { gizmoLayout } from '../tools/selectTool';
import type { PointerSample } from '../tools/types';
import { copySelection, deleteSelection, duplicateSelection, pasteClipboard, selectionBox, styleSelection, transformSelection } from './objectActions';
import { objectSelection, selectObjects } from './objectSelection';
import { beginStylePreview, endStylePreview, updateStylePreview } from './objectActions';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let layer: string;

const sample = (x: number, y: number, mods: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: 0, button: 0, shift: false, alt: false, ctrl: false, ...mods });
const labels = () => {
  const h = editor.history.snapshot();
  return h.labels.slice(0, h.cursor);
};
const key = (k: string, mods: { shift?: boolean; ctrl?: boolean; alt?: boolean } = {}) => editor.activeTool!.onKey!(editor, { key: k, shift: !!mods.shift, ctrl: !!mods.ctrl, alt: !!mods.alt });
const obj = (id: string) => editor.objectIndex.get(layer, id)!;

/** A 64x64 bottom-centre stamp at (x, y) covers x-32..x+32, y-64..y. Centre at (x, y-32). */
const stamp = (id: string, x: number, y: number, extra: Partial<PlacedObject> = {}): PlacedObject => ({ id, asset: 'tree', x, y, ...extra });

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'battlemap', width: 4096, height: 4096 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.assets = new StaticAssetCatalog([testAsset('tree'), testAsset('flag', { customColours: 2 })]);
  // No grid snapping in these tests unless asked for.
  editor.doc = { ...editor.doc, canvas: { ...editor.doc.canvas, grid: { ...editor.doc.canvas.grid, kind: 'none' } } };
  layer = await editor.addLayer('stamps');
  await editor.editObjects(layer, 'seed', { put: [stamp('a', 100, 200), stamp('b', 300, 200), stamp('c', 500, 200), stamp('g1', 100, 600, { group: 'G' }), stamp('g2', 200, 600, { group: 'G' })], remove: [] });
  editor.setTool('select');
});

describe('select tool: picking', () => {
  it('V is the select tool, in the navigate group, editing stamps layers', () => {
    const t = editor.tools.get('select')!;
    expect([t.hotkey, t.group, t.layerKinds]).toEqual(['V', 'navigate', ['stamps']]);
    expect(editor.activeLayerId).toBe(layer);
  });

  it('click selects the object under the pointer; Shift adds; Ctrl toggles; empty click clears', () => {
    const sel = objectSelection(editor);
    const click = (x: number, y: number, m: Partial<PointerSample> = {}) => {
      editor.pointerDown(sample(x, y, m));
      editor.pointerUp(sample(x, y, m));
    };
    click(100, 180);
    expect([...sel.ids]).toEqual(['a']);
    click(300, 180, { shift: true });
    expect([...sel.ids].sort()).toEqual(['a', 'b']);
    click(100, 180, { ctrl: true });
    expect([...sel.ids]).toEqual(['b']);
    click(1000, 1000);
    expect(sel.size).toBe(0);
  });

  it('selecting one member selects the group', () => {
    editor.pointerDown(sample(100, 580));
    editor.pointerUp(sample(100, 580));
    expect([...objectSelection(editor).ids].sort()).toEqual(['g1', 'g2']);
  });

  it('marquee picks objects whose centre is inside; Alt-drag lassos', () => {
    editor.pointerDown(sample(50, 100));
    editor.pointerMove(sample(350, 250));
    expect(objectSelection(editor).marquee).not.toBeNull();
    editor.pointerUp(sample(350, 250));
    expect([...objectSelection(editor).ids].sort()).toEqual(['a', 'b']);
    expect(objectSelection(editor).marquee).toBeNull();
    // A quad around c only.
    editor.pointerDown(sample(450, 100, { alt: true }));
    for (const [x, y] of [[600, 100], [600, 260], [450, 260]]) editor.pointerMove(sample(x, y, { alt: true }));
    editor.pointerUp(sample(450, 100, { alt: true }));
    expect([...objectSelection(editor).ids]).toEqual(['c']);
  });
});

describe('select tool: transforms are one undo step', () => {
  it('drag moves the selection live and records "Move N objects"', async () => {
    selectObjects(editor, layer, ['a', 'b']);
    editor.pointerDown(sample(100, 180));
    editor.pointerMove(sample(110, 185));
    editor.pointerMove(sample(150, 200));
    expect(obj('a').x).toBe(150); // live
    editor.pointerUp(sample(150, 200));
    await editor.idle();
    expect([obj('a').x, obj('a').y, obj('b').x, obj('b').y]).toEqual([150, 220, 350, 220]);
    expect(labels().at(-1)).toBe('Move 2 objects');
    await editor.undo();
    expect([obj('a').x, obj('b').x]).toEqual([100, 300]);
    expect([...objectSelection(editor).ids].sort()).toEqual(['a', 'b']); // ids survive undo
  });

  it('Esc mid-drag puts the selection back and records nothing (ED4a 7)', async () => {
    selectObjects(editor, layer, ['a', 'b']);
    const steps = labels().length;
    editor.pointerDown(sample(100, 180));
    editor.pointerMove(sample(110, 185));
    editor.pointerMove(sample(400, 260));
    expect(obj('a').x).toBe(400); // live
    expect(key('Escape')).toBe(true);
    expect(editor.objectStroking).toBe(false);
    expect([obj('a').x, obj('a').y, obj('b').x]).toEqual([100, 200, 300]);
    // The pointer-up that follows finds no drag; the selection is kept.
    editor.pointerUp(sample(400, 260));
    await editor.idle();
    expect(labels().length).toBe(steps);
    expect([obj('a').x, obj('b').x]).toEqual([100, 300]);
    expect([...objectSelection(editor).ids].sort()).toEqual(['a', 'b']);
    expect(objectSelection(editor).gizmo).toBeNull();
  });

  it('Shift locks the move to one axis; a grid snaps unless Alt', async () => {
    selectObjects(editor, layer, ['a']);
    editor.pointerDown(sample(100, 180));
    editor.pointerMove(sample(140, 190, { shift: true }));
    editor.pointerUp(sample(140, 190, { shift: true }));
    expect([obj('a').x, obj('a').y]).toEqual([140, 200]);
    editor.doc = { ...editor.doc, canvas: { ...editor.doc.canvas, grid: { ...editor.doc.canvas.grid, kind: 'square', pxPerSquare: 100 } } };
    editor.pointerDown(sample(140, 180));
    editor.pointerMove(sample(163, 197));
    editor.pointerUp(sample(163, 197));
    expect([obj('a').x, obj('a').y]).toEqual([150, 200]); // half cells
    editor.pointerDown(sample(150, 180));
    editor.pointerMove(sample(163, 197, { alt: true }));
    editor.pointerUp(sample(163, 197, { alt: true }));
    expect([obj('a').x, obj('a').y]).toEqual([163, 217]);
  });

  it('the rotate handle rotates about the box centre (Shift = 15 deg steps)', async () => {
    selectObjects(editor, layer, ['a', 'b']);
    const box = selectionBox(editor)!;
    const g = gizmoLayout(editor, box);
    const c = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 };
    editor.pointerDown(sample(g.rot.x, g.rot.y));
    // Drag to the right of the centre: a quarter turn clockwise (snapped).
    editor.pointerMove(sample(c.x + 300, c.y + 7, { shift: true }));
    editor.pointerUp(sample(c.x + 300, c.y + 7, { shift: true }));
    await editor.idle();
    expect(obj('a').rot).toBeCloseTo(Math.PI / 2, 9);
    // a (100, 200) about c (200, 168): offset (-100, 32) turns to (-32, -100).
    expect(obj('a').x).toBeCloseTo(c.x - 32, 6);
    expect(obj('a').y).toBeCloseTo(c.y - 100, 6);
    expect(labels().at(-1)).toBe('Rotate 2 objects');
  });

  it('a corner handle scales uniformly about the opposite corner', async () => {
    selectObjects(editor, layer, ['a']);
    const box = selectionBox(editor)!; // 68..132 x 136..200
    const g = gizmoLayout(editor, box);
    editor.pointerDown(sample(g.corners.se.x, g.corners.se.y));
    editor.pointerMove(sample(box.minX + 128, box.minY + 128));
    editor.pointerUp(sample(box.minX + 128, box.minY + 128));
    await editor.idle();
    expect(obj('a').scale).toBeCloseTo(2, 9);
    const b = selectionBox(editor)!;
    expect([b.minX, b.minY]).toEqual([box.minX, box.minY]);
    expect(labels().at(-1)).toBe('Scale 1 object');
  });
});

describe('select tool: keys and actions', () => {
  it('Del deletes, arrows nudge, Esc deselects', async () => {
    selectObjects(editor, layer, ['a']);
    expect(key('ArrowRight')).toBe(true);
    expect(key('ArrowDown', { shift: true })).toBe(true);
    await editor.idle();
    expect([obj('a').x, obj('a').y]).toEqual([101, 210]);
    expect(labels().slice(-2)).toEqual(['Nudge 1 object', 'Nudge 1 object']);
    expect(key('Delete')).toBe(true);
    await editor.idle();
    expect(editor.objectIndex.get(layer, 'a')).toBeUndefined();
    expect(objectSelection(editor).size).toBe(0);
    await editor.undo();
    expect(obj('a')).toBeDefined();
    selectObjects(editor, layer, ['a']);
    expect(key('Escape')).toBe(true);
    expect(objectSelection(editor).size).toBe(0);
    expect(key('Escape')).toBe(false); // nothing to deselect: the page may have it
  });

  it('Ctrl+G groups only with a selection (else the landmass wizard keeps it); Ctrl+Shift+G ungroups', async () => {
    expect(key('g', { ctrl: true })).toBe(false);
    selectObjects(editor, layer, ['a', 'b']);
    expect(key('g', { ctrl: true })).toBe(true);
    await editor.idle();
    expect(obj('a').group).toBeDefined();
    expect(obj('a').group).toBe(obj('b').group);
    objectSelection(editor).clear();
    selectObjects(editor, layer, ['a']);
    expect(objectSelection(editor).size).toBe(2);
    expect(key('G', { ctrl: true, shift: true })).toBe(true);
    await editor.idle();
    expect(obj('a').group).toBeUndefined();
    expect(labels().slice(-2)).toEqual(['Group 2 objects', 'Ungroup 2 objects']);
  });

  it('copy / paste / duplicate make fresh ids and select them; undo drops them from the selection', async () => {
    selectObjects(editor, layer, ['g1', 'g2']);
    expect(copySelection(editor)).toBe(2);
    const pasted = await pasteClipboard(editor);
    expect(pasted).toHaveLength(2);
    expect([...objectSelection(editor).ids].sort()).toEqual([...pasted].sort());
    const [p1, p2] = pasted.map(obj);
    expect(p1.group).toBeDefined();
    expect(p1.group).toBe(p2.group);
    expect(p1.group).not.toBe('G');
    const dup = await duplicateSelection(editor, 10, 0);
    expect(obj(dup[0]).x).toBe(obj(pasted[0]).x + 10);
    expect(editor.objectsOf(layer)).toHaveLength(9);
    await editor.undo();
    expect(objectSelection(editor).size).toBe(0);
    expect(labels().at(-1)).toBe('Paste 2 objects');
  });

  it('order keys change z; flips and rotate keys are steps', async () => {
    selectObjects(editor, layer, ['a']);
    key(']');
    key('}');
    await editor.idle();
    expect(obj('a').z).toBe(1);
    key('[', { shift: true });
    key('H', { shift: true });
    key('.');
    await editor.idle();
    expect(obj('a').z).toBe(-1);
    expect(obj('a').flipX).toBe(true);
    expect(obj('a').rot).toBeCloseTo(Math.PI / 12, 9);
    expect(labels().slice(-4)).toEqual(['Bring forward 1 object', 'Send to back 1 object', 'Flip 1 object left-right', 'Rotate 1 object']);
  });

  it('a style preview is applied live and recorded once', async () => {
    selectObjects(editor, layer, ['a', 'b']);
    const before = labels().length;
    expect(beginStylePreview(editor, 'Hue')).toBe(true);
    for (const h of [10, 20, 30]) updateStylePreview(editor, { hsv: { h, s: 1, v: 1 } });
    expect(obj('a').hsv).toEqual({ h: 30, s: 1, v: 1 });
    await endStylePreview(editor);
    expect(labels().length).toBe(before + 1);
    expect(labels().at(-1)).toBe('Hue (2 objects)');
    await styleSelection(editor, { colour: { slot: 0, value: '#ff0000' } });
    expect(obj('b').colours).toEqual(['#ff0000', null, null]);
    await editor.undo();
    await editor.undo();
    expect(obj('a').hsv).toBeUndefined();
  });

  it('a locked layer refuses transforms with a notice', async () => {
    selectObjects(editor, layer, ['a']);
    await editor.setLayer(layer, { locked: true });
    expect(await transformSelection(editor, { dx: 5 })).toBe(false);
    expect(editor.notice?.message).toMatch(/locked/);
    expect(await deleteSelection(editor)).toBe(0);
  });
});

describe('scale', () => {
  it('moving 1,000 selected stamps on a 50k layer stays well inside a frame per apply', async () => {
    const put: PlacedObject[] = [];
    for (let i = 0; i < 50000; i++) put.push(stamp(`t${i}`, (i % 250) * 16, Math.floor(i / 250) * 16 + 64));
    await editor.editObjects(layer, 'forest', { put, remove: [] });
    selectObjects(editor, layer, put.slice(0, 1000).map((o) => o.id));
    const first = obj('t0');
    editor.pointerDown(sample(first.x, first.y - 10));
    const t0 = performance.now();
    const N = 20;
    for (let i = 1; i <= N; i++) editor.pointerMove(sample(first.x + i * 3, first.y - 10));
    const per = (performance.now() - t0) / N;
    editor.pointerUp(sample(first.x + N * 3, first.y - 10));
    await editor.idle();
    expect(obj('t999').x).toBe(put[999].x + N * 3);
    expect(labels().at(-1)).toBe('Move 1000 objects');
    // Generous for CI noise; measured ~3 ms per apply in node on the dev laptop (index + journal + doc).
    expect(per).toBeLessThan(60);
  });
});
