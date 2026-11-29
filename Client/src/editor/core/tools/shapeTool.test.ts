import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import type { ShapeItem } from '../document/vector';
import { MemoryJournalStore } from '../io/journal';
import { MATERIALS } from '../paint/materials';
import { syncCodec } from '../raster/codec';
import { vectorDrafts } from '../vector/drafts';
import {
  SHAPE_TOOL_ID,
  addShape,
  boxFromDrag,
  deleteShapes,
  duplicateShape,
  orderShape,
  previewShapeOptions,
  commitShapeOptions,
  resizeBox,
  rotateShape,
  selectShape,
  setShapeOptions,
  shapeHandles,
  shapeStyleFromOptions,
  shapeUi,
  shapesOnLayer,
  snapShapePoint,
} from '../vector/shapeActions';
import { registerBuiltinTools } from './builtinTools';
import { ROTATE_KNOB_PX } from './shapeTool';
import type { PointerSample } from './types';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let clock = 0;

interface Mods {
  shift?: boolean;
  alt?: boolean;
  ctrl?: boolean;
  time?: number;
}
const sample = (x: number, y: number, m: Mods = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: m.time ?? (clock += 1000), button: 0, shift: !!m.shift, alt: !!m.alt, ctrl: !!m.ctrl });
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  await editor.idle();
};
const shapes = () => editor.doc.shapes;
const labels = () => {
  const s = editor.history.snapshot();
  return s.labels.slice(0, s.cursor);
};
const key = (k: string, m: Mods = {}) => editor.activeTool!.onKey!(editor, { key: k, shift: !!m.shift, alt: !!m.alt, ctrl: !!m.ctrl });

/** A press-drag-release with the shape tool. */
async function drag(x0: number, y0: number, x1: number, y1: number, m: Mods = {}) {
  editor.pointerDown(sample(x0, y0, m));
  editor.pointerMove(sample((x0 + x1) / 2, (y0 + y1) / 2, m));
  editor.pointerMove(sample(x1, y1, m));
  editor.pointerUp(sample(x1, y1, m));
  await settle();
}
async function click(x: number, y: number, m: Mods = {}) {
  editor.pointerDown(sample(x, y, m));
  editor.pointerUp(sample(x, y, m));
  await settle();
}
const setMode = (mode: 0 | 1 | 2) => editor.setToolOptions(SHAPE_TOOL_ID, { mode });

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'battlemap', width: 4200, height: 4200 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.setTool(SHAPE_TOOL_ID);
});

describe('shape tool: drawing', () => {
  it('drags a rectangle snapped to the grid: one "Draw shape" step on a new Paths layer', async () => {
    setMode(1);
    await drag(143, 137, 418, 284);
    expect(shapes()).toHaveLength(1);
    const s = shapes()[0];
    expect(s.kind).toBe('rect');
    expect(s.box).toEqual({ cx: 280, cy: 210, rx: 140, ry: 70 });
    expect(allLayers(editor.doc).find((l) => l.id === s.layer)?.kind).toBe('paths');
    expect(labels().slice(-1)).toEqual(['Draw shape']);
    expect(shapeUi(editor).selected).toBe(s.id);
    expect(vectorDrafts(editor).shape).toBeNull();
    // Material from the options (default cobble on the tool).
    expect(s.fill.material).toBe('cobble');
    await editor.undo();
    expect(shapes()).toHaveLength(0);
  });

  it('Shift = circle, Alt = from the centre (and snapping stays on in a box drag)', async () => {
    setMode(2);
    await drag(1000, 1000, 1100, 1050, { shift: true, alt: true });
    const s = shapes()[0];
    expect(s.kind).toBe('ellipse');
    expect(s.box).toEqual({ cx: 1000, cy: 1000, rx: 100, ry: 100 });
    // Corner-to-corner with Shift: a square whose side is the longer drag.
    setMode(1);
    await drag(2000, 2000, 2060, 2030, { shift: true, ctrl: true });
    expect(shapes()[1].box).toEqual({ cx: 2030, cy: 2030, rx: 30, ry: 30 });
  });

  it('a click without a drag draws nothing', async () => {
    setMode(1);
    await click(500, 500);
    expect(shapes()).toHaveLength(0);
  });

  it('polygon: click points, Backspace removes the last, Enter finishes; Alt turns snapping off', async () => {
    setMode(0);
    await click(141, 141);
    await click(700, 100, { alt: true });
    await click(900, 900);
    expect(shapeUi(editor).drawing).toEqual([140, 140, 700, 100, 900, 900]);
    expect(key('Backspace')).toBe(true);
    expect(shapeUi(editor).drawing).toEqual([140, 140, 700, 100]);
    editor.pointerHover(sample(281, 700));
    expect(vectorDrafts(editor).shape?.points).toEqual([140, 140, 700, 100, 280, 700]);
    await click(281, 700);
    expect(key('Enter')).toBe(true);
    await settle();
    expect(shapes()).toHaveLength(1);
    expect(shapes()[0]).toMatchObject({ kind: 'polygon', points: [140, 140, 700, 100, 280, 700] });
    expect(labels().slice(-1)).toEqual(['Draw shape']);
    expect(vectorDrafts(editor).shape).toBeNull();
  });

  it('polygon: clicking the first point or double-clicking finishes; Esc cancels', async () => {
    setMode(0);
    await click(1000, 1000);
    await click(1300, 1000);
    await click(1300, 1300);
    await click(1003, 1002); // the first point
    expect(shapes()).toHaveLength(1);
    expect(shapes()[0].points).toEqual([1000, 1000, 1300, 1000, 1300, 1300]);

    await click(2000, 2000, { ctrl: true });
    await click(2300, 2000);
    await click(2300, 2300, { time: 50_000 });
    await click(2300, 2300, { time: 50_200 }); // second click of a double-click
    expect(shapes()).toHaveLength(2);
    expect(shapes().find((s) => s.points[0] === 2000)!.points).toHaveLength(6);

    await click(3000, 3000);
    await click(3300, 3000);
    expect(key('Escape')).toBe(true);
    expect(shapeUi(editor).drawing).toBeNull();
    await settle();
    expect(shapes()).toHaveLength(2);
  });

  it('snaps to other shapes\' corners before the grid', async () => {
    await addShape(editor, { kind: 'polygon', points: [1003, 1007, 1203, 1007, 1103, 1207] });
    const r = snapShapePoint(editor, 1009, 1001, 10);
    expect(r).toEqual({ x: 1003, y: 1007, to: 'corner' });
    expect(snapShapePoint(editor, 2805, 1500, 10)).toEqual({ x: 2800, y: 1500, to: 'grid' });
    expect(snapShapePoint(editor, 2850, 1500, 10).to).toBeNull();
  });
});

describe('shape tool: selecting and editing', () => {
  let rect: ShapeItem;
  beforeEach(async () => {
    setMode(1);
    await drag(1400, 1400, 1960, 1820);
    rect = shapes()[0];
    selectShape(editor, null);
  });

  it('click selects (and loads its style); a drag moves it as one step; Esc mid-drag puts it back', async () => {
    editor.setToolOptions(SHAPE_TOOL_ID, { material: -1, opacity: 0.5 });
    await click(1600, 1600);
    expect(shapeUi(editor).selected).toBe(rect.id);
    expect(editor.toolOptions(SHAPE_TOOL_ID).opacity).toBe(1);
    expect(editor.toolOptions(SHAPE_TOOL_ID).material).toBe(MATERIALS.findIndex((m) => m.id === 'cobble'));

    const before = labels().length;
    await drag(1600, 1600, 1743, 1600); // snaps the corner 1400 -> 1543 -> 1540 (grid)
    expect(shapes()[0].box).toMatchObject({ cx: 1680 + 140, cy: 1610 });
    expect(labels().length).toBe(before + 1);
    expect(labels().slice(-1)).toEqual(['Move shape']);

    editor.pointerDown(sample(1800, 1600));
    editor.pointerMove(sample(2200, 1600));
    expect(shapes()[0].box!.cx).not.toBe(1820);
    expect(key('Escape')).toBe(true);
    expect(shapes()[0].box!.cx).toBe(1820);
    editor.pointerUp(sample(2200, 1600));
    await settle();
    expect(labels().length).toBe(before + 1);
  });

  it('resize handles keep the opposite side; rotate knob turns it (Shift = 15° steps)', async () => {
    selectShape(editor, rect.id);
    // Bottom-right corner (1960, 1820) -> (2240, 1960).
    await drag(1960, 1820, 2241, 1962);
    expect(shapes()[0].box).toEqual({ cx: 1820, cy: 1680, rx: 420, ry: 280 });
    expect(labels().slice(-1)).toEqual(['Resize shape']);
    const knob = shapeHandles(shapes()[0], ROTATE_KNOB_PX).find((h) => h.kind === 'rotate')!;
    // Drag the knob a little clockwise, with Shift: snaps to 0, then further to 15°.
    const c = { x: 1820, y: 1680 };
    const r = Math.hypot(knob.x - c.x, knob.y - c.y);
    const a = -Math.PI / 2 + (16 * Math.PI) / 180;
    await drag(knob.x, knob.y, c.x + r * Math.cos(a), c.y + r * Math.sin(a), { shift: true });
    expect(shapes()[0].box!.rot).toBeCloseTo((15 * Math.PI) / 180, 9);
    expect(labels().slice(-1)).toEqual(['Rotate shape']);
  });

  it('polygon handles: drag a vertex, drag an edge midpoint to insert, Ctrl+click deletes', async () => {
    await deleteShapes(editor, [rect.id]);
    const p = (await addShape(editor, { kind: 'polygon', points: [1000, 1000, 1500, 1000, 1500, 1500, 1000, 1500] }))!;
    await drag(1500, 1500, 1683, 1677, { alt: true });
    expect(editor.vectorItem('shapes', p.id)!.points.slice(4, 6)).toEqual([1683, 1677]);
    expect(labels().slice(-1)).toEqual(['Move shape point']);
    await drag(1250, 1000, 1250, 900, { alt: true });
    expect(editor.vectorItem('shapes', p.id)!.points).toEqual([1000, 1000, 1250, 900, 1500, 1000, 1683, 1677, 1000, 1500]);
    expect(labels().slice(-1)).toEqual(['Insert shape point']);
    await click(1250, 900, { ctrl: true });
    expect(editor.vectorItem('shapes', p.id)!.points).toHaveLength(8);
    expect(labels().slice(-1)).toEqual(['Delete shape point']);
  });

  it('changing an option restyles the selection: one undo step each, previews without one', async () => {
    selectShape(editor, rect.id);
    const n = labels().length;
    await setShapeOptions(editor, { material: -1, colour: 0x336699 });
    expect(shapes()[0].fill).toMatchObject({ material: null, colour: '#336699' });
    expect(labels().slice(-1)).toEqual(['Change shape material']);
    previewShapeOptions(editor, { opacity: 0.4 });
    expect(shapes()[0].fill.opacity).toBe(1);
    expect(vectorDrafts(editor).shape?.fill.opacity).toBe(0.4);
    expect(vectorDrafts(editor).hidden.has(rect.id)).toBe(true);
    await commitShapeOptions(editor, ['opacity']);
    expect(shapes()[0].fill.opacity).toBe(0.4);
    expect(vectorDrafts(editor).shape).toBeNull();
    await setShapeOptions(editor, { border: 1, borderStyle: 3, borderWidth: 20 });
    expect(shapes()[0].border).toEqual({ style: 'dashed', colour: '#3b2a1a', width: 20 });
    expect(labels().length).toBe(n + 3);
    await editor.undo();
    expect(shapes()[0].border).toBeUndefined();
  });

  it('keys: Delete removes, Ctrl+D duplicates offset one square, ] / [ restack', async () => {
    selectShape(editor, rect.id);
    expect(key('d', { ctrl: true })).toBe(true);
    await settle();
    expect(shapes()).toHaveLength(2);
    const copy = shapes().find((s) => s.id !== rect.id)!;
    expect(copy.box).toMatchObject({ cx: rect.box!.cx + 140, cy: rect.box!.cy + 140 });
    expect(shapeUi(editor).selected).toBe(copy.id);
    expect(shapesOnLayer(editor, rect.layer).map((s) => s.id)).toEqual([rect.id, copy.id]);
    expect(key('[')).toBe(true);
    await settle();
    expect(shapesOnLayer(editor, rect.layer).map((s) => s.id)).toEqual([copy.id, rect.id]);
    expect(key('Delete')).toBe(true);
    await settle();
    expect(shapes().map((s) => s.id)).toEqual([rect.id]);
    expect(shapeUi(editor).selected).toBeNull();
  });
});

describe('shape actions (pure)', () => {
  it('boxFromDrag: corners, centre, square, too small', () => {
    expect(boxFromDrag(0, 0, 100, 50, false, false)).toEqual({ cx: 50, cy: 25, rx: 50, ry: 25 });
    expect(boxFromDrag(0, 0, -100, 50, true, false)).toEqual({ cx: -50, cy: 50, rx: 50, ry: 50 });
    expect(boxFromDrag(10, 10, 30, 15, false, true)).toEqual({ cx: 10, cy: 10, rx: 20, ry: 5 });
    expect(boxFromDrag(0, 0, 0.2, 40, false, false)).toBeNull();
  });

  it('resizeBox works in the rotated frame; rotateShape turns polygons about a pivot', () => {
    const s: ShapeItem = { id: 's', layer: 'l', kind: 'rect', points: [], box: { cx: 0, cy: 0, rx: 10, ry: 5, rot: Math.PI / 2 }, fill: { material: null, colour: '#000000', opacity: 1 } };
    // Rotated 90°: local +x points down. Drag the local right edge (hx = 1) to y = 30.
    const r = resizeBox(s, 1, 0, 0, 30, false);
    expect(r.box!.rx).toBeCloseTo(20);
    expect(r.box!.ry).toBe(5);
    expect(r.box!.cx).toBeCloseTo(0);
    expect(r.box!.cy).toBeCloseTo(10);
    const p: ShapeItem = { ...s, kind: 'polygon', box: undefined, points: [10, 0, 0, 10, -10, 0] };
    const q = rotateShape(p, Math.PI / 2, 0, 0);
    expect(q.points.map((v) => Math.round(v) + 0)).toEqual([0, 10, -10, 0, 0, -10]);
  });

  it('style from options: material index, flat colour, border on / off', () => {
    const o = { ...editor.toolOptions(SHAPE_TOOL_ID), material: -1, colour: 0x112233, opacity: 0.5, border: 1, borderStyle: 0, borderColour: 0xff0000, borderWidth: 6 };
    expect(shapeStyleFromOptions(o)).toEqual({ fill: { material: null, colour: '#112233', opacity: 0.5 }, border: { style: 'solid', colour: '#ff0000', width: 6 } });
    expect(shapeStyleFromOptions({ ...o, border: 0, material: 0, materialScale: 2 })).toEqual({ fill: { material: MATERIALS[0].id, colour: '#112233', opacity: 0.5, scale: 2 }, border: null });
  });

  it('orderShape renumbers z within the layer only', async () => {
    const a = (await addShape(editor, { kind: 'polygon', points: [0, 0, 10, 0, 0, 10] }))!;
    const b = (await addShape(editor, { kind: 'polygon', points: [0, 0, 10, 0, 0, 10] }))!;
    const c = (await addShape(editor, { kind: 'polygon', points: [0, 0, 10, 0, 0, 10] }))!;
    expect(shapesOnLayer(editor, a.layer).map((s) => s.id)).toEqual([a.id, b.id, c.id]);
    expect(await orderShape(editor, a.id, 'front')).toBe(true);
    expect(shapesOnLayer(editor, a.layer).map((s) => s.id)).toEqual([b.id, c.id, a.id]);
    expect(await orderShape(editor, a.id, 'front')).toBe(false);
    expect(await orderShape(editor, c.id, 'back')).toBe(true);
    expect(shapesOnLayer(editor, a.layer).map((s) => s.id)).toEqual([c.id, b.id, a.id]);
    const d = (await duplicateShape(editor, b.id))!;
    expect(shapesOnLayer(editor, a.layer).at(-1)!.id).toBe(d.id);
  });
});
