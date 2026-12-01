import { beforeEach, describe, expect, it } from 'vitest';
import { Editor, type ProjectApi } from '../Editor';
import { MemorySpillStore } from '../commands/History';
import { createDocument } from '../document/createDocument';
import { normalizeOverlay, type CompassItem, type ScaleBarItem, type TraceItem } from '../document/overlays';
import { MemoryJournalStore } from '../io/journal';
import { syncCodec } from '../raster/codec';
import { registerBuiltinTools } from '../tools/builtinTools';
import { BOX_TOOL_ID, CARTO_TOOL_ID } from '../tools/overlayTools';
import type { PointerSample } from '../tools/types';
import { vectorDrafts } from '../vector/drafts';
import {
  addOverlay,
  applyOverlayHandle,
  commitOverlayField,
  duplicateOverlay,
  edgeInset,
  hitOverlay,
  niceNumber,
  orderOverlay,
  overlayCtx,
  overlayHandles,
  overlayUi,
  traceRadii,
  previewOverlayField,
  selectOverlay,
  setCartoMode,
  setFrame,
  snapOverlay,
} from './overlayActions';
import { setTraceSize } from './geometry';
import { formatScaleNumber, scaleBarLabels, scaleBarParts } from './scaleBar';

const api: ProjectApi = {
  saveDocument: async () => ({ revision: 2 }),
  missingTiles: async () => [],
  putTile: async () => undefined,
  fetchTiles: async () => new Map(),
};

let editor: Editor;
let clock = 0;
const sample = (x: number, y: number, m: { shift?: boolean; alt?: boolean; ctrl?: boolean } = {}): PointerSample => ({ x, y, sx: x, sy: y, pressure: 0.5, time: (clock += 1000), button: 0, shift: !!m.shift, alt: !!m.alt, ctrl: !!m.ctrl });
const settle = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  await editor.idle();
};
const labels = () => {
  const s = editor.history.snapshot();
  return s.labels.slice(0, s.cursor);
};
async function drag(x0: number, y0: number, x1: number, y1: number, m: { shift?: boolean; alt?: boolean; ctrl?: boolean } = {}) {
  editor.pointerDown(sample(x0, y0, m));
  editor.pointerMove(sample((x0 + x1) / 2, (y0 + y1) / 2, m));
  editor.pointerMove(sample(x1, y1, m));
  editor.pointerUp(sample(x1, y1, m));
  await settle();
}
async function click(x: number, y: number, m: { alt?: boolean } = {}) {
  editor.pointerDown(sample(x, y, m));
  editor.pointerUp(sample(x, y, m));
  await settle();
}

beforeEach(async () => {
  editor = await Editor.open(
    { id: 'p1', name: 'Map', revision: 1, document: createDocument({ mode: 'atlas', width: 4096, height: 2048 }) },
    { api, codec: syncCodec, journalStore: new MemoryJournalStore(), spill: new MemorySpillStore(), ramCapBytes: 256 << 20, diskCapBytes: 1 << 30, autosaveMs: 0 },
  );
  registerBuiltinTools(editor);
});

describe('scale bar maths', () => {
  const bar = normalizeOverlay({ kind: 'scaleBar', id: 'sb', layer: 'o', x: 100, y: 500, segments: 4, segmentUnits: 25, numbers: 'all', unitLabel: '', fontSize: 40 }) as ScaleBarItem;
  const ctx = { perPixel: 0.5, unit: 'mi' as const };
  it('blocks alternate, ticks at the ends of every block, length from the units', () => {
    const p = scaleBarParts(bar, ctx);
    expect(p.length).toBe(200);
    expect(p.blocks.map((b) => b.colour)).toEqual([0, 1, 0, 1]);
    expect(p.ticks).toEqual([100, 150, 200, 250, 300]);
  });
  it('numbers over the ticks, the unit name after the last one; ends / none', () => {
    const l = scaleBarLabels(bar, ctx);
    expect(l.map((x) => x.text)).toEqual(['0', '25', '50', '75', '100', 'Miles']);
    expect(l[1].x).toBe(150);
    expect(l[5].x).toBeGreaterThan(300);
    expect(l[0].y).toBeLessThan(bar.y - bar.height / 2);
    expect(scaleBarLabels({ ...bar, numbers: 'ends' }, ctx).map((x) => x.text)).toEqual(['0', '100', 'Miles']);
    const none = scaleBarLabels({ ...bar, numbers: 'none', unitLabel: 'Leagues' }, ctx);
    expect(none.map((x) => x.text)).toEqual(['Leagues']);
    expect(none[0].y).toBe(bar.y);
    expect(scaleBarLabels(bar, { perPixel: 0.5, unit: 'km' }).at(-1)!.text).toBe('Kilometres');
  });
  it('formats numbers and picks nice segment sizes', () => {
    expect(formatScaleNumber(2.5)).toBe('2.5');
    expect(formatScaleNumber(1000)).toBe('1,000');
    expect(niceNumber(37)).toBe(25);
    expect(niceNumber(0.7)).toBe(0.5);
    expect(niceNumber(180)).toBe(100);
  });
});

describe('overlay actions', () => {
  it('addOverlay makes an Overlays layer and selects; the frame is unique', async () => {
    const c = await addOverlay(editor, { kind: 'compass', x: 500, y: 500 });
    expect(c).toBeTruthy();
    expect(overlayUi(editor).selected).toBe(c!.id);
    await setFrame(editor, { texture: 'hatch_opaque' });
    await addOverlay(editor, { kind: 'frame', texture: 'celtic_leaves' });
    const frames = editor.doc.overlays.filter((o) => o.kind === 'frame');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ texture: 'celtic_leaves' });
  });

  it('hit tests prefer items over the frame; duplicate + order', async () => {
    await setFrame(editor, {});
    const c = (await addOverlay(editor, { kind: 'compass', x: 120, y: 120, size: 200 }))!;
    expect(hitOverlay(editor, 120, 120, 2)?.id).toBe(c.id);
    expect(hitOverlay(editor, 2000, 10, 2)?.kind).toBe('frame');
    expect(hitOverlay(editor, 2000, 1000, 2)).toBeNull();
    const d = (await duplicateOverlay(editor, c.id))!;
    expect(d.z).toBe(1);
    expect(await orderOverlay(editor, d.id, 'back')).toBe(true);
    expect(editor.vectorItem('overlays', d.id)!.z).toBeUndefined();
    expect(editor.vectorItem('overlays', c.id)!.z).toBe(1);
  });

  it('snaps bounds to the edge margins (inside the frame) and centres to the centre lines', async () => {
    const inset = edgeInset(editor);
    expect(inset).toBeCloseTo(4096 * 0.015);
    const c = normalizeOverlay({ kind: 'compass', id: 'c', layer: 'o', x: 4096 - inset - 100 - 5, y: 1024 + 7, size: 200 }) as CompassItem;
    const s = snapOverlay(editor, c, 20);
    expect(s.x).toBeCloseTo(4096 - inset - 100, 0);
    expect(s.y).toBeCloseTo(1024, 0);
    await setFrame(editor, {});
    expect(edgeInset(editor)).toBeGreaterThan(inset + 50);
  });

  it('handles: compass resize / rotate, scale bar length to nice numbers (Alt exact)', () => {
    const ctx = overlayCtx(editor);
    const c = normalizeOverlay({ kind: 'compass', id: 'c', layer: 'o', x: 1000, y: 1000, size: 200 }) as CompassItem;
    const hs = overlayHandles(c, ctx, 20);
    const corner = hs.find((h) => h.kind === 'resize')!;
    const bigger = applyOverlayHandle(c, corner, { x: 850, y: 850, x0: corner.x, y0: corner.y, shift: false, alt: false }, ctx) as CompassItem;
    expect(bigger.size).toBe(300);
    const rot = hs.find((h) => h.kind === 'rotate')!;
    const turned = applyOverlayHandle(c, rot, { x: 1200, y: 1000, x0: rot.x, y0: rot.y, shift: true, alt: false }, ctx) as CompassItem;
    expect(turned.rot).toBeCloseTo(Math.PI / 2);
    const bar = normalizeOverlay({ kind: 'scaleBar', id: 's', layer: 'o', x: 100, y: 100, segments: 4, segmentUnits: 10 }) as ScaleBarItem;
    const lh = overlayHandles(bar, ctx, 20)[0];
    const per = ctx.perPixel;
    const nice = applyOverlayHandle(bar, lh, { x: 100 + 37 * 4 / per, y: 100, x0: lh.x, y0: lh.y, shift: false, alt: false }, ctx) as ScaleBarItem;
    expect(nice.segmentUnits).toBe(25);
    const exact = applyOverlayHandle(bar, lh, { x: 100 + 37 * 4 / per, y: 100, x0: lh.x, y0: lh.y, shift: false, alt: true }, ctx) as ScaleBarItem;
    expect(exact.segmentUnits).toBeCloseTo(37, 1);
  });

  // Plan/11 UI4 (W13).
  it('trace handles: 8 scale handles + a rotate knob, and every one of them scales it EVENLY', () => {
    const ctx = overlayCtx(editor);
    setTraceSize('a1', 400, 200);
    const t = normalizeOverlay({ kind: 'trace', id: 't', layer: 'o', assetId: 'a1', cx: 1000, cy: 1000, scale: 1 }) as TraceItem;
    expect(traceRadii(t)).toEqual({ rx: 200, ry: 100 });
    const hs = overlayHandles(t, ctx, 20);
    expect(hs.filter((h) => h.kind === 'resize')).toHaveLength(8);
    expect(hs.filter((h) => h.kind === 'rotate')).toHaveLength(1);
    // The bottom-right corner, dragged out to twice its distance from the fixed top-left corner.
    const se = hs.find((h) => h.kind === 'resize' && h.hx === 1 && h.hy === 1)!;
    expect([se.x, se.y]).toEqual([1200, 1100]);
    const big = applyOverlayHandle(t, se, { x: 1400, y: 1300, x0: se.x, y0: se.y, shift: false, alt: false }, ctx) as TraceItem;
    expect(big.scale).toBe(2);
    // The opposite corner stayed put, so the centre moved by half the growth.
    expect([big.cx - traceRadii(big).rx, big.cy - traceRadii(big).ry]).toEqual([800, 900]);
    // An EDGE handle scales both sides the same, because a trace has one scale (it can't squash).
    const e = hs.find((h) => h.kind === 'resize' && h.hx === 1 && h.hy === 0)!;
    const wide = applyOverlayHandle(t, e, { x: 1600, y: 1000, x0: e.x, y0: e.y, shift: false, alt: false }, ctx) as TraceItem;
    expect(wide.scale).toBe(2); // 800 -> 1600 across, from a left edge that did not move
    expect(wide.cx - traceRadii(wide).rx).toBe(800);
    expect(traceRadii(wide).rx / traceRadii(wide).ry).toBe(2); // still 400 x 200
    // The knob turns it, in 15 degree steps with Shift. Rotation is about the centre, so the
    // centre never moves.
    const rot = hs.find((h) => h.kind === 'rotate')!;
    const turned = applyOverlayHandle(t, rot, { x: 1200, y: 1000, x0: rot.x, y0: rot.y, shift: true, alt: false }, ctx) as TraceItem;
    expect(turned.rot).toBeCloseTo(Math.PI / 2);
    expect([turned.cx, turned.cy]).toEqual([1000, 1000]);
    // Dragging a handle to the centre leaves a tiny picture, never a zero or negative one.
    const tiny = applyOverlayHandle(t, se, { x: 1000, y: 1000, x0: se.x, y0: se.y, shift: false, alt: false }, ctx) as TraceItem;
    expect(tiny.scale).toBeGreaterThan(0);
  });

  it('panel fields: preview shows a draft over the hidden original; commit is ONE step; no target edits the template', async () => {
    const c = (await addOverlay(editor, { kind: 'compass', x: 500, y: 500 }))!;
    const n = labels().length;
    previewOverlayField(editor, 'compass', { size: 300 });
    previewOverlayField(editor, 'compass', { size: 350 });
    expect(vectorDrafts(editor).overlay).toMatchObject({ id: c.id, size: 350 });
    expect(vectorDrafts(editor).hidden.has(c.id)).toBe(true);
    expect(labels()).toHaveLength(n);
    await commitOverlayField(editor, 'compass', { size: 400 });
    expect(editor.vectorItem('overlays', c.id)).toMatchObject({ size: 400 });
    expect(vectorDrafts(editor).overlay).toBeNull();
    expect(labels()).toHaveLength(n + 1);
    selectOverlay(editor, null);
    await commitOverlayField(editor, 'compass', { size: 123 });
    expect(labels()).toHaveLength(n + 1);
    const d = (await addOverlay(editor, { kind: 'compass', x: 900, y: 500 }))!;
    expect(d).toMatchObject({ size: 123 });
  });
});

describe('box and cartography tools', () => {
  it('box tool: drag draws one "Add box" step; drag the box moves it in one step; Esc mid-drag restores', async () => {
    editor.setTool(BOX_TOOL_ID);
    await drag(1000, 600, 1600, 900);
    const b = editor.doc.overlays.find((o) => o.kind === 'box')!;
    expect(b).toMatchObject({ cx: 1300, cy: 750, rx: 300, ry: 150, texture: 'fancy_paper' });
    expect(labels().slice(-1)).toEqual(['Add box']);
    await drag(1300, 750, 1350, 760, { alt: true });
    expect(editor.vectorItem('overlays', b.id)).toMatchObject({ cx: 1350, cy: 760 });
    expect(labels().slice(-1)).toEqual(['Move box']);
    editor.pointerDown(sample(1350, 760, { alt: true }));
    editor.pointerMove(sample(1500, 900, { alt: true }));
    editor.activeTool!.onKey!(editor, { key: 'Escape', shift: false, alt: false, ctrl: false });
    editor.pointerUp(sample(1500, 900));
    await settle();
    expect(editor.vectorItem('overlays', b.id)).toMatchObject({ cx: 1350, cy: 760 });
    editor.activeTool!.onKey!(editor, { key: 'Delete', shift: false, alt: false, ctrl: false });
    await settle();
    expect(editor.vectorItem('overlays', b.id)).toBeUndefined();
  });

  it('cartography tool: hover shows the ghost, click places; click selects; scale bar mode', async () => {
    editor.setTool(CARTO_TOOL_ID);
    editor.pointerHover(sample(2000, 1000, { alt: true }));
    expect(vectorDrafts(editor).overlay).toMatchObject({ kind: 'compass', x: 2000, y: 1000 });
    await click(2000, 1000, { alt: true });
    const c = editor.doc.overlays.find((o) => o.kind === 'compass')!;
    expect(c).toMatchObject({ x: 2000, y: 1000 });
    expect(vectorDrafts(editor).overlay).toBeNull();
    expect(overlayUi(editor).selected).toBe(c.id);
    await click(500, 500); // deselects first
    expect(overlayUi(editor).selected).toBeNull();
    setCartoMode(editor, 'scaleBar');
    await click(1000, 1800, { alt: true });
    const s = editor.doc.overlays.find((o) => o.kind === 'scaleBar') as ScaleBarItem;
    expect(s).toBeTruthy();
    expect(labels().slice(-1)).toEqual(['Add scale bar']);
    await click(2000, 1000);
    expect(overlayUi(editor).selected).toBe(c.id);
  });
});
