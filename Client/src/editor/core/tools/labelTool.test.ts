import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { allLayers, createDocument } from '../document/createDocument';
import type { LabelItem } from '../document/labels';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { caretAt, caretIndexAt, selectionQuads } from '../labels/caret';
import {
  LABEL_TOOL_ID,
  activePreset,
  addLabel,
  applyPresetToLabel,
  beginLabelEdit,
  commitLabelPanel,
  copyLabelStyle,
  curveFromDrag,
  deletePreset,
  endLabelEdit,
  fitLabelToPath,
  labelHandles,
  labelUi,
  orderLabel,
  pasteLabelStyle,
  previewLabelPanel,
  rotationFromPointer,
  savePreset,
  selectLabel,
  setLabelEditText,
  snapLabelPoint,
  splineFromCurve,
  styleOf,
  updatePreset,
} from '../labels/labelActions';
import { labelLayout } from '../labels/layout';
import { vectorDrafts } from '../vector/drafts';
import { mapLabelPresets } from '../theme/labelPresets';
import { registerBuiltinTools } from './builtinTools';
import type { PointerSample } from './types';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let t = 0;

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
  editor.setTool(LABEL_TOOL_ID);
  t += 10_000; // keep clicks of different tests apart (double-click timing)
});

const sample = (x: number, y: number, over: Partial<PointerSample> = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: (t += 1000), button: 0, shift: false, alt: false, ctrl: false, ...over });
const click = async (x: number, y: number, over: Partial<PointerSample> = {}) => {
  const s = sample(x, y, over);
  editor.pointerDown(s);
  editor.pointerUp(s);
  await editor.idle();
  await new Promise((r) => setTimeout(r, 0));
};
const steps = () => {
  const s = editor.history.snapshot();
  return s.labels.slice(0, s.cursor);
};
const key = (k: string, over: Partial<{ shift: boolean; ctrl: boolean; alt: boolean }> = {}) => editor.activeTool!.onKey!(editor, { key: k, shift: false, alt: false, ctrl: false, ...over });

describe('label tool: place and type in place', () => {
  it('a click starts a session with a draft (no document write per keystroke); Enter-commit is ONE step', async () => {
    await click(1000, 600);
    const ui = labelUi(editor);
    expect(ui.edit?.isNew).toBe(true);
    // The first label makes a "Labels" layer (its own step).
    expect(allLayers(editor.doc).some((l) => l.kind === 'labels' && l.name === 'Labels')).toBe(true);
    const before = steps().length;
    setLabelEditText(editor, 'Eb', 2, 2);
    setLabelEditText(editor, 'Ebor', 4, 4);
    setLabelEditText(editor, 'Eboron', 6, 6);
    expect(editor.doc.labels).toHaveLength(0);
    expect(vectorDrafts(editor).label?.text).toBe('Eboron');
    const item = await endLabelEdit(editor, true);
    expect(item).toMatchObject({ text: 'Eboron', x: 1000, y: 600, preset: activePreset(editor).id });
    expect(editor.doc.labels).toHaveLength(1);
    expect(steps().slice(before)).toEqual(['Add label']);
    expect(vectorDrafts(editor).label).toBeNull();
    expect(labelUi(editor).selected).toBe(item!.id);
  });

  it('an empty commit writes nothing; Esc drops the session', async () => {
    await click(500, 500);
    const before = steps().length;
    await endLabelEdit(editor, true);
    expect(editor.doc.labels).toHaveLength(0);
    expect(steps().length).toBe(before);
    await click(500, 500);
    setLabelEditText(editor, 'Gone', 4, 4);
    expect(key('Escape')).toBe(true);
    await editor.idle();
    expect(editor.doc.labels).toHaveLength(0);
    expect(labelUi(editor).edit).toBeNull();
  });

  it('clicking away commits; double-clicking a label edits it in place (original hidden); emptied = deleted', async () => {
    await click(1000, 600);
    setLabelEditText(editor, 'Port Royal', 10, 10);
    await click(3000, 1500); // away
    expect(editor.doc.labels.map((l) => l.text)).toEqual(['Port Royal']);
    expect(labelUi(editor).edit).toBeNull(); // the away click only committed
    const id = editor.doc.labels[0].id;
    // Double-click on the text.
    await click(1000, 600);
    t -= 900; // the second click 100 ms after the first
    await click(1000, 600);
    const e = labelUi(editor).edit!;
    expect(e).toMatchObject({ id, isNew: false, text: 'Port Royal', selStart: 0, selEnd: 10 });
    expect(vectorDrafts(editor).hidden.has(id)).toBe(true);
    // A click inside places the caret (no commit).
    await click(1000, 600);
    expect(labelUi(editor).edit).not.toBeNull();
    setLabelEditText(editor, 'Port Royal\nHarbour', 18, 18);
    const before = steps().length;
    await endLabelEdit(editor, true);
    expect(editor.vectorItem('labels', id)!.text).toBe('Port Royal\nHarbour');
    expect(steps().slice(before)).toEqual(['Edit label text']);
    beginLabelEdit(editor, id);
    setLabelEditText(editor, '   ', 0, 0);
    await endLabelEdit(editor, true);
    expect(editor.doc.labels).toHaveLength(0);
  });
});

describe('label tool: select, drag, keys', () => {
  it('drag moves (ONE step), Esc mid-drag restores, keys nudge / order / delete / duplicate', async () => {
    const a = (await addLabel(editor, { text: 'Alpha', x: 800, y: 800 }))!;
    selectLabel(editor, null);
    const before = steps().length;
    editor.pointerDown(sample(800, 800));
    editor.pointerMove(sample(850, 810));
    editor.pointerMove(sample(900, 820));
    editor.pointerUp(sample(900, 820));
    await editor.idle();
    expect(editor.vectorItem('labels', a.id)).toMatchObject({ x: 900, y: 820 });
    expect(steps().slice(before)).toEqual(['Move label']);
    // Esc mid-drag.
    editor.pointerDown(sample(900, 820));
    editor.pointerMove(sample(1200, 1200));
    expect(key('Escape')).toBe(true);
    editor.pointerUp(sample(1200, 1200));
    await editor.idle();
    expect(editor.vectorItem('labels', a.id)).toMatchObject({ x: 900, y: 820 });

    selectLabel(editor, a.id);
    key('ArrowRight');
    key('ArrowDown', { shift: true });
    await editor.idle();
    expect(editor.vectorItem('labels', a.id)).toMatchObject({ x: 901, y: 830 });
    key('d', { ctrl: true });
    await editor.idle();
    expect(editor.doc.labels).toHaveLength(2);
    const copy = editor.doc.labels.find((l) => l.id !== a.id)!;
    expect(labelUi(editor).selected).toBe(copy.id);
    expect(await orderLabel(editor, copy.id, 'back')).toBe(true);
    expect(editor.vectorItem('labels', copy.id)!.z ?? 0).toBe(0);
    key('Delete');
    await editor.idle();
    expect(editor.doc.labels.map((l) => l.id)).toEqual([a.id]);
    // Enter opens it for editing.
    selectLabel(editor, a.id);
    key('Enter');
    expect(labelUi(editor).edit?.id).toBe(a.id);
  });

  it('handles: rotate knob (Shift = 15°), curve knob bends WD-style; a spline label shows point handles', async () => {
    const a = (await addLabel(editor, { text: 'Kingdom', x: 1000, y: 1000 }))!;
    const [rot, curve] = labelHandles(a, 30, 20);
    expect(rot.kind).toBe('rotate');
    expect(rot.y).toBeLessThan(a.y);
    expect(curve.kind).toBe('curve');
    expect(curve.y).toBeGreaterThan(a.y);
    expect(rotationFromPointer(a, a.x + 100, a.y, false)).toBeCloseTo(Math.PI / 2);
    expect(rotationFromPointer(a, a.x + 100, a.y - 7, true)).toBeCloseTo(Math.PI / 2);
    // Drag the curve knob up by half the width -> fully arched.
    const half = (labelLayout(a).textBounds.maxX - labelLayout(a).textBounds.minX) / 2;
    expect(curveFromDrag(a, 0, curve.x, curve.y, curve.x, curve.y - half)).toBeCloseTo(1);
    expect(curveFromDrag(a, 0, curve.x, curve.y, curve.x, curve.y + half / 2)).toBeCloseTo(-0.5);
    const s: LabelItem = { ...a, spline: [-100, 0, 0, -30, 100, 0] };
    expect(labelHandles(s, 30, 20).map((h) => h.kind)).toEqual(['point', 'point', 'point']);
  });

  it('snaps to the grid cell centre when the grid is shown, to path ends, and not with Alt', async () => {
    editor.writeDoc([{ path: ['canvas', 'grid'], value: { ...editor.doc.canvas.grid, kind: 'square', visible: true, pxPerSquare: 100, offsetX: 0, offsetY: 0 } }]);
    expect(snapLabelPoint(editor, 148, 260, 10)).toMatchObject({ x: 150, y: 250, to: 'grid' });
    const layer = await editor.addLayer('paths', 'Paths');
    await editor.editVector('paths', 'p', { put: [{ id: 'p1', layer, points: [2000, 1000, 2400, 1000], style: 'solid', colour: '#000000', width: 3 }], remove: [] });
    expect(snapLabelPoint(editor, 2006, 1004, 10)).toMatchObject({ x: 2000, y: 1000, to: 'path' });
    expect(snapLabelPoint(editor, 2204, 997, 10)).toMatchObject({ x: 2200, y: 1000, to: 'path' }); // the middle
    await click(148, 260, { alt: true });
    expect(labelUi(editor).edit?.base).toMatchObject({ x: 148, y: 260 });
  });
});

describe('caret geometry follows the layout', () => {
  it('carets sit between glyphs; clicks map back to offsets; selection quads cover the glyphs', () => {
    const l: LabelItem = { id: 'l', layer: 'L', text: 'Abc\nde', x: 500, y: 500, font: 'IM Fell DW Pica', size: 100, colour: '#000000' };
    const L = labelLayout(l);
    const c0 = caretAt(l, L, 0);
    const c3 = caretAt(l, L, 3);
    expect(c0.cx).toBeLessThan(c3.cx);
    expect(Math.abs(c0.cy - c3.cy)).toBeLessThan(1e-6);
    const c4 = caretAt(l, L, 4); // start of line 2
    expect(c4.cy).toBeGreaterThan(c0.cy);
    // The caret spans ~ a line across the text direction.
    expect(Math.hypot(c0.x1 - c0.x0, c0.y1 - c0.y0)).toBeGreaterThan(50);
    const g = L.glyphs[1]; // 'b'
    expect(caretIndexAt(l, L, g.x - 1, g.y)).toBe(1);
    expect(caretIndexAt(l, L, g.x + 1, g.y)).toBe(2);
    expect(selectionQuads(L, 1, 5)).toHaveLength(3); // b, c, d (the newline has no glyph)
    // On an arc, carets turn with the text.
    const arc = { ...l, text: 'Arched', curve: 0.5 };
    const LA = labelLayout(arc);
    expect(caretAt(arc, LA, 0).rot).toBeLessThan(caretAt(arc, LA, 6).rot);
    // Empty text: the caret sits at the anchor.
    const empty = { ...l, text: '' };
    expect(caretAt(empty, labelLayout(empty), 0)).toMatchObject({ cx: 500, cy: 500 });
  });
});

describe('fit to path, presets and style', () => {
  it('fit to path copies the shape once into the label spline (reversed to read left to right); straighten clears it', async () => {
    const layer = await editor.addLayer('paths', 'Paths');
    await editor.editVector('paths', 'p', { put: [{ id: 'river', layer, points: [3000, 500, 2000, 700, 1000, 500], style: 'solid', colour: '#000000', width: 3 }], remove: [] });
    const a = (await addLabel(editor, { text: 'Silverrun', x: 200, y: 200, curve: 0.3 }))!;
    expect(await fitLabelToPath(editor, a.id, 'river')).toBe(true);
    const f = editor.vectorItem('labels', a.id)!;
    expect(f.curve).toBeUndefined();
    expect(f.spline![0] + f.x).toBeCloseTo(1000); // reversed: starts at the left end
    expect(f.x).toBeCloseTo(2000, -1);
    // No link: moving the path later leaves the label alone.
    await editor.editVector('paths', 'p2', { put: [{ id: 'river', layer, points: [0, 0, 10, 10], style: 'solid', colour: '#000000', width: 3 }], remove: [] });
    expect(editor.vectorItem('labels', a.id)!.spline).toEqual(f.spline);
    expect(splineFromCurve([0, 0])).toBeNull();
  });

  it('save as / update / delete preset are one step each and map presets override the theme', async () => {
    const a = (await addLabel(editor, { text: 'Style me', x: 500, y: 500, style: { colour: '#ff0000', size: 128 } }))!;
    const before = steps().length;
    const p = (await savePreset(editor, 'Red cities', styleOf(a)))!;
    expect(p.id).toBe('my-red-cities');
    expect(p.size).toBeCloseTo(60, 0); // 128 px on a 4096 map = 60 WD px at 1920
    expect(mapLabelPresets(editor.doc)[0].id).toBe('my-red-cities');
    expect(activePreset(editor).id).toBe('my-red-cities');
    expect(await updatePreset(editor, 'town', { ...styleOf(a), colour: '#00ff00' })).toBeTruthy();
    expect(mapLabelPresets(editor.doc).filter((q) => q.id === 'town')).toHaveLength(1);
    expect(mapLabelPresets(editor.doc).find((q) => q.id === 'town')!.colour).toBe('#00ff00');
    expect(await deletePreset(editor, 'town')).toBe(true); // the theme's Town comes back
    expect(mapLabelPresets(editor.doc).find((q) => q.id === 'town')!.colour).not.toBe('#00ff00');
    expect(steps().slice(before)).toEqual(['Save label preset "Red cities"', 'Update label preset "Town"', 'Delete label preset "Town"']);
    expect(await applyPresetToLabel(editor, a.id, 'water')).toBe(true);
    expect(editor.vectorItem('labels', a.id)!.preset).toBe('water');
  });

  it('a slider drag previews as a draft and commits ONE step; copy / paste style', async () => {
    const a = (await addLabel(editor, { text: 'One', x: 500, y: 500 }))!;
    const b = (await addLabel(editor, { text: 'Two', x: 900, y: 500, style: { colour: '#123456', outline: null as never } }))!;
    selectLabel(editor, a.id);
    const before = steps().length;
    previewLabelPanel(editor, { size: 80 });
    previewLabelPanel(editor, { size: 90 });
    expect(editor.vectorItem('labels', a.id)!.size).not.toBe(90);
    expect(vectorDrafts(editor).label?.size).toBe(90);
    expect(vectorDrafts(editor).hidden.has(a.id)).toBe(true);
    await commitLabelPanel(editor);
    expect(editor.vectorItem('labels', a.id)!.size).toBe(90);
    expect(steps().slice(before)).toEqual(['Change label size']);
    expect(vectorDrafts(editor).hidden.size).toBe(0);
    copyLabelStyle(editor, b.id);
    expect(await pasteLabelStyle(editor, a.id)).toBe(true);
    expect(editor.vectorItem('labels', a.id)!.colour).toBe('#123456');
    expect(editor.vectorItem('labels', a.id)!.text).toBe('One');
  });
});
