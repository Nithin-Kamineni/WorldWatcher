/** Cartography overlay actions (Phase 6, Plan/03 §8): boxes / cartouches, the frame, compass
 * roses, windrose rhumb lines and the scale bar. ONE module shared by the box tool (Shift+X), the
 * Cartography tool, their option panels, the right-click menu and the automation commands, so a
 * key, a click and an AI edit are the same code (the Phase 5 shapeActions pattern).
 *
 *   - UI state (`overlayUi`): the selection, the Cartography sub-mode, and the TEMPLATES the next
 *     box / compass / rhumb lines / scale bar is made from. Never journaled; one per editor
 *     (WeakMap). It follows the vector deltas, so an undone item drops out of the selection.
 *   - Every edit is `Editor.editVector('overlays', ...)` - one undo step with a readable name;
 *     drags are vector strokes (overlayTools.ts).
 *   - Panels edit the selected item when it is of the panel's kind (live preview = draft over the
 *     hidden original, one undo step when let go), otherwise the template.
 *   - Snapping (U11): the compass, the scale bar (and boxes) snap their bounds to the canvas edge
 *     margins (inside the frame when there is one) and to the canvas centre lines. Alt = off.
 *
 * Pure apart from the Editor it is handed. `overlayActions.test.ts`. */
import { allLayers, findLayer } from '../document/createDocument';
import { BOX_TEXTURES, FRAME_TEXTURES, frameOf, normalizeOverlay, type BoxItem, type CompassItem, type FrameItem, type OverlayItem, type OverlayKind, type ScaleBarItem, type TraceItem, type WindroseItem } from '../document/overlays';
import { compareZ, newVectorId } from '../document/vector';
import type { Editor } from '../Editor';
import { DEFAULT_FONT } from '../labels/fonts';
import type { AABB } from '../vector/geometry';
import { resizeBox, shapeHandles } from '../vector/shapeActions';
import type { ShapeItem } from '../document/vector';
import { ensureVectorLayer } from '../vector/vectorLayers';
import { setHiddenVectors, setOverlayDraft, vectorDrafts } from '../vector/drafts';
import { overlayContextOf, overlayGeometry, traceSize, type OverlayContext } from './geometry';
import { frameMargins } from './nineSlice';
import { scaleBarLength } from './scaleBar';

export const BOX_TOOL_ID = 'box';
export const CARTO_TOOL_ID = 'cartography';

export type CartoMode = 'compass' | 'windrose' | 'scaleBar';
export const CARTO_MODES: readonly CartoMode[] = ['compass', 'windrose', 'scaleBar'];
export const CARTO_MODE_LABEL: Record<CartoMode, string> = { compass: 'Compass', windrose: 'Rhumb lines', scaleBar: 'Scale bar' };
export const OVERLAY_KIND_LABEL: Record<OverlayKind, string> = { box: 'Box', frame: 'Frame', compass: 'Compass', windrose: 'Rhumb lines', scaleBar: 'Scale bar', trace: 'Trace image' };

/** Kinds these tools edit (the trace image is agent (d)'s). */
export type CartoKind = 'box' | 'frame' | 'compass' | 'windrose' | 'scaleBar';
export const CARTO_KINDS: ReadonlySet<OverlayKind> = new Set<OverlayKind>(['box', 'frame', 'compass', 'windrose', 'scaleBar']);

/** Box styles in picker order: WD's 6 boxes, then the frames (big cartouches). */
export const BOX_STYLE_NAMES: readonly string[] = [...BOX_TEXTURES, ...FRAME_TEXTURES];

export const SNAP_SCREEN_PX = 10;
export const HANDLE_SCREEN_PX = 8;
/** Screen px from an item's top edge to its rotate knob. */
export const ROTATE_KNOB_PX = 28;

// ------------------------------------------------------------------------------ UI state

type Template<K extends OverlayItem> = Partial<Omit<K, 'id' | 'layer' | 'kind'>>;

export interface OverlayTemplates {
  box: Template<BoxItem>;
  compass: Template<CompassItem>;
  windrose: Template<WindroseItem>;
  scaleBar: Template<ScaleBarItem>;
  frame: Template<FrameItem>;
}

export interface OverlayUiState {
  selected: string | null;
  mode: CartoMode;
  templates: OverlayTemplates;
  version: number;
}

const uiStates = new WeakMap<Editor, OverlayUiState>();

export function overlayUi(editor: Editor): OverlayUiState {
  let s = uiStates.get(editor);
  if (!s) {
    const state: OverlayUiState = { selected: null, mode: 'compass', templates: { box: {}, compass: {}, windrose: {}, scaleBar: {}, frame: {} }, version: 0 };
    s = state;
    uiStates.set(editor, s);
    editor.onVector((coll, delta) => {
      if (!state.selected) return;
      if (coll === null || delta === null || coll === 'overlays') {
        if (!editor.vectorItem('overlays', state.selected)) state.selected = null;
        state.version++;
      }
    });
  }
  return s;
}

export function selectedOverlay(editor: Editor): OverlayItem | undefined {
  const id = overlayUi(editor).selected;
  return id ? editor.vectorItem('overlays', id) : undefined;
}

export function selectOverlay(editor: Editor, id: string | null): void {
  const s = overlayUi(editor);
  if (s.selected === id) return;
  s.selected = id;
  s.version++;
  editor.emit();
}

export function setCartoMode(editor: Editor, mode: CartoMode): void {
  const s = overlayUi(editor);
  if (s.mode === mode) return;
  s.mode = mode;
  s.version++;
  editor.emit();
}

// ------------------------------------------------------------------------------ context

/** The overlay context of the document, and the index brought up to date when the canvas size
 * or units changed under it (a writeDoc, not a vector delta). */
export function overlayCtx(editor: Editor): OverlayContext {
  const ctx = overlayContextOf(editor.doc);
  const have = editor.vectorIndex.overlayContext;
  if (have.canvasWidth !== ctx.canvasWidth || have.canvasHeight !== ctx.canvasHeight || have.perPixel !== ctx.perPixel || have.unit !== ctx.unit) {
    editor.vectorIndex.refreshOverlays((o) => o.kind === 'frame' || o.kind === 'scaleBar' || o.kind === 'windrose');
  }
  return ctx;
}

const longEdge = (ctx: OverlayContext) => Math.max(ctx.canvasWidth, ctx.canvasHeight);
/** WD sizes are authored at a 1920 px wide map. */
const wdScale = (ctx: OverlayContext) => longEdge(ctx) / 1920;

/** 1, 2, 2.5, 5 x 10^k: the nearest "nice" number at or below v (>0). */
export function niceNumber(v: number): number {
  if (!(v > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / p;
  const n = f >= 5 ? 5 : f >= 2.5 ? 2.5 : f >= 2 ? 2 : 1;
  return Math.round(n * p * 1e6) / 1e6;
}

// ------------------------------------------------------------------------------ defaults

export function defaultBox(ctx: OverlayContext): Template<BoxItem> {
  const k = wdScale(ctx);
  return { rx: Math.round(120 * k), ry: Math.round(40 * k), texture: 'fancy_paper', tint: '#ffffff' };
}

export function defaultCompass(ctx: OverlayContext): Template<CompassItem> {
  return { size: Math.round(longEdge(ctx) * 0.09), assetId: null, tint: '#ffffff' };
}

export function defaultWindrose(ctx: OverlayContext, colour = '#3e3728'): Template<WindroseItem> {
  return {
    colour,
    lineWidth: Math.max(1, Math.round(1.5 * wdScale(ctx) * 10) / 10),
    divisions: 16,
    innerRadius: 0,
    // WD's default reaches past the map edge from anywhere on it.
    outerRadius: Math.round(Math.hypot(ctx.canvasWidth, ctx.canvasHeight)),
  };
}

export function defaultScaleBar(ctx: OverlayContext): Template<ScaleBarItem> {
  const k = wdScale(ctx);
  const segments = 4;
  // WD's bar is 256 px wide at 1920: a nice number of units near that.
  const units = 256 * k * ctx.perPixel;
  return {
    segments,
    segmentUnits: niceNumber(units / segments),
    height: Math.max(2, Math.round(12 * k)),
    lineWidth: Math.max(1, Math.round(2 * k * 10) / 10),
    colours: ['#2b2118', '#f2e8d0', '#2b2118'],
    numbers: 'all',
    unitLabel: '',
    font: DEFAULT_FONT,
    fontSize: Math.max(8, Math.round(20 * k)),
    fontColour: '#2b2118',
    outline: { width: Math.max(1, Math.round(2 * k * 10) / 10), colour: '#f2e8d0', opacity: 0.85 },
  };
}

export function defaultFrame(): Template<FrameItem> {
  return { texture: 'celtic_dotted', tint: '#ffffff' };
}

function themeWindroseColour(editor: Editor): string | undefined {
  const t = (editor.doc as unknown as { themeOverrides?: Record<string, unknown> }).themeOverrides;
  const c = t?.windroseColour;
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c : undefined;
}

/** The template the next item of `kind` is made from: defaults for this map + the panel's edits. */
export function overlayTemplate<K extends keyof OverlayTemplates>(editor: Editor, kind: K): OverlayTemplates[K] {
  const ctx = overlayCtx(editor);
  const t = overlayUi(editor).templates;
  const base: Record<keyof OverlayTemplates, object> = {
    box: defaultBox(ctx),
    compass: defaultCompass(ctx),
    windrose: defaultWindrose(ctx, themeWindroseColour(editor)),
    scaleBar: defaultScaleBar(ctx),
    frame: defaultFrame(),
  };
  return { ...base[kind], ...t[kind] } as OverlayTemplates[K];
}

export function setOverlayTemplate<K extends keyof OverlayTemplates>(editor: Editor, kind: K, patch: OverlayTemplates[K]): void {
  const s = overlayUi(editor);
  s.templates = { ...s.templates, [kind]: { ...s.templates[kind], ...patch } };
  s.version++;
  editor.emit();
}

// ------------------------------------------------------------------------------ queries

function visibleOverlayLayers(editor: Editor): Set<string> {
  return new Set(allLayers(editor.doc).filter((l) => l.kind === 'overlays' && l.visible).map((l) => l.id));
}

/** The topmost overlay under (x, y) within `tol`, on a visible layer; `kinds` filters. */
export function hitOverlay(editor: Editor, x: number, y: number, tol: number, kinds: ReadonlySet<OverlayKind> = CARTO_KINDS): OverlayItem | null {
  overlayCtx(editor);
  const hits = editor.vectorIndex.hitTest(x, y, tol, { coll: 'overlays', layers: visibleOverlayLayers(editor) });
  // Within the slot order: everything else draws above boxes, the frame is the last resort (it
  // covers the whole edge of the map).
  const rank = (o: OverlayItem) => (o.kind === 'frame' ? 0 : o.kind === 'box' ? 1 : 2);
  const list = hits.map((h) => h.item as OverlayItem).filter((o) => kinds.has(o.kind));
  list.sort((a, b) => rank(b) - rank(a) || compareZ(b, a));
  return list[0] ?? null;
}

/** Render slot for stacking: the frame always draws first in its slot, so it never stacks. */
const slotOf = (o: OverlayItem) => (o.kind === 'box' ? 'boxes' : o.kind === 'trace' ? 'trace' : o.kind === 'frame' ? 'frame' : 'overlays');

/** Items sharing a layer and render slot with `o`, bottom to top. */
export function overlaySiblings(editor: Editor, o: OverlayItem): OverlayItem[] {
  return editor.doc.overlays.filter((x) => x.layer === o.layer && slotOf(x) === slotOf(o)).sort(compareZ);
}

function topZ(editor: Editor, layer: string, kind: OverlayKind): number | undefined {
  let z: number | undefined;
  const slot = slotOf({ kind } as OverlayItem);
  for (const o of editor.doc.overlays) if (o.layer === layer && slotOf(o) === slot) z = Math.max(z ?? -Infinity, o.z ?? 0);
  return z;
}

export function worldTol(editor: Editor, screenPx: number): number {
  return screenPx / Math.max(1e-6, editor.camera.zoom);
}

// ------------------------------------------------------------------------------ edits

type NewOverlay = { kind: CartoKind; layer?: string; [k: string]: unknown };

/** Add an item (ONE undo step; an "Overlays" layer first if the map has none) on top of its
 * slot, filled in from the kind's template, and select it. The frame is unique: adding one
 * replaces the map's frame. Null when invalid / refused. */
export async function addOverlay(editor: Editor, init: NewOverlay, label?: string): Promise<OverlayItem | null> {
  const kind = init.kind;
  if (kind === 'frame') return setFrame(editor, init as Partial<FrameItem>);
  const layer = init.layer ?? (await ensureVectorLayer(editor, 'overlays'));
  const top = topZ(editor, layer, kind);
  const raw = { ...overlayTemplate(editor, kind), ...init, id: newVectorId('overlays'), layer, z: init.z ?? (top === undefined ? 0 : Math.floor(top) + 1) };
  const item = normalizeOverlay(raw);
  if (!item) return null;
  const ok = await editor.editVector('overlays', label ?? `Add ${OVERLAY_KIND_LABEL[kind].toLowerCase()}`, { put: [item], remove: [] });
  if (!ok) return null;
  selectOverlay(editor, item.id);
  return item;
}

/** Replace an item by a modified copy (ONE undo step). False when unchanged / invalid / refused. */
export async function updateOverlay(editor: Editor, next: OverlayItem, label: string): Promise<boolean> {
  const cur = editor.vectorItem('overlays', next.id);
  const n = normalizeOverlay(next);
  if (!cur || !n || JSON.stringify(n) === JSON.stringify(cur)) return false;
  return editor.editVector('overlays', label, { put: [n], remove: [] });
}

/** Merge `patch` into an item (undefined values delete the field). */
export function patched<T extends OverlayItem>(item: T, patch: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...item };
  for (const [k, v] of Object.entries(patch)) {
    if (k === 'id' || k === 'kind') continue;
    if (v === undefined || v === null) delete out[k];
    else out[k] = v;
  }
  return (normalizeOverlay(out) ?? item) as T;
}

export async function patchOverlay(editor: Editor, id: string, patch: Record<string, unknown>, label?: string): Promise<boolean> {
  const cur = editor.vectorItem('overlays', id);
  if (!cur) return false;
  return updateOverlay(editor, patched(cur, patch), label ?? `Edit ${OVERLAY_KIND_LABEL[cur.kind].toLowerCase()}`);
}

export async function deleteOverlays(editor: Editor, ids: readonly string[]): Promise<boolean> {
  const have = ids.filter((id) => editor.vectorItem('overlays', id));
  if (!have.length) return false;
  const one = have.length === 1 ? editor.vectorItem('overlays', have[0])! : null;
  return editor.editVector('overlays', one ? `Delete ${OVERLAY_KIND_LABEL[one.kind].toLowerCase()}` : `Delete ${have.length} overlays`, { put: [], remove: have });
}

/** A copy offset by 2 % of the long edge, on top of its slot; it becomes the selection. The
 * frame can't be duplicated (one per map). */
export async function duplicateOverlay(editor: Editor, id: string): Promise<OverlayItem | null> {
  const o = editor.vectorItem('overlays', id);
  if (!o || o.kind === 'frame') return null;
  const off = Math.round(longEdge(overlayCtx(editor)) * 0.02);
  const top = topZ(editor, o.layer, o.kind) ?? 0;
  const copy = { ...translateOverlay(o, off, off), id: newVectorId('overlays'), z: Math.floor(top) + 1 } as OverlayItem;
  const ok = await editor.editVector('overlays', `Duplicate ${OVERLAY_KIND_LABEL[o.kind].toLowerCase()}`, { put: [copy], remove: [] });
  if (!ok) return null;
  selectOverlay(editor, copy.id);
  return copy;
}

export type OverlayOrder = 'front' | 'forward' | 'backward' | 'back';
const ORDER_LABEL: Record<OverlayOrder, string> = { front: 'Bring to front', forward: 'Bring forward', backward: 'Send backward', back: 'Send to back' };

/** Re-stack among the items of its layer and slot (z renumbered where it changes; one step). */
export async function orderOverlay(editor: Editor, id: string, dir: OverlayOrder): Promise<boolean> {
  const o = editor.vectorItem('overlays', id);
  if (!o) return false;
  const list = overlaySiblings(editor, o);
  const i = list.findIndex((x) => x.id === id);
  const j = dir === 'front' ? list.length - 1 : dir === 'back' ? 0 : dir === 'forward' ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
  if (i === j) return false;
  const order = list.slice();
  order.splice(i, 1);
  order.splice(j, 0, o);
  const put: OverlayItem[] = [];
  order.forEach((it, k) => {
    if ((it.z ?? 0) === k) return;
    const next = { ...it };
    if (k === 0) delete next.z;
    else next.z = k;
    put.push(next);
  });
  return editor.editVector('overlays', `${ORDER_LABEL[dir]} (${OVERLAY_KIND_LABEL[o.kind].toLowerCase()})`, { put, remove: [] });
}

/** Turn the frame on / restyle it (ONE undo step). The map keeps a single FrameItem. */
export async function setFrame(editor: Editor, patch: Partial<FrameItem>, label?: string): Promise<FrameItem | null> {
  const cur = frameOf(editor.doc.overlays);
  if (cur) {
    const next = patched(cur, { ...patch, layer: patch.layer ?? cur.layer });
    if (JSON.stringify(next) === JSON.stringify(cur)) return cur;
    return (await editor.editVector('overlays', label ?? 'Change frame', { put: [next], remove: [] })) ? next : null;
  }
  const layer = patch.layer ?? (await ensureVectorLayer(editor, 'overlays'));
  const item = normalizeOverlay({ ...overlayTemplate(editor, 'frame'), ...patch, kind: 'frame', id: newVectorId('overlays'), layer }) as FrameItem | null;
  if (!item) return null;
  return (await editor.editVector('overlays', label ?? 'Add frame', { put: [item], remove: [] })) ? item : null;
}

export async function clearFrame(editor: Editor): Promise<boolean> {
  const cur = frameOf(editor.doc.overlays);
  if (!cur) return false;
  return editor.editVector('overlays', 'Remove frame', { put: [], remove: [cur.id] });
}

export function overlayLayerBlocker(editor: Editor, o: OverlayItem): string | null {
  return editor.vectorEditBlocker('overlays', o.layer);
}

export function overlayLayerName(editor: Editor, o: OverlayItem): string {
  return findLayer(editor.doc, o.layer)?.name ?? o.layer;
}

// ------------------------------------------------------------------------------ panel edits

/** The item a panel of `kind` edits right now: the selection when it is that kind. */
export function panelTarget(editor: Editor, kind: CartoKind): OverlayItem | undefined {
  if (kind === 'frame') return frameOf(editor.doc.overlays);
  const s = selectedOverlay(editor);
  return s && s.kind === kind ? s : undefined;
}

/** The value a panel shows for `key`: the target's field, else the template's, else `fallback`. */
export function overlayFieldValue<T>(editor: Editor, kind: CartoKind, key: string, fallback: T): T {
  const t = panelTarget(editor, kind) as unknown as Record<string, unknown> | undefined;
  const v = t ? t[key] : (overlayTemplate(editor, kind) as Record<string, unknown>)[key];
  return (v === undefined ? fallback : v) as T;
}

/** A slider / colour picker moving: show the target restyled (draft over the hidden original),
 * no undo step - or, with no target, edit the template. `commitOverlayField` ends it. */
export function previewOverlayField(editor: Editor, kind: CartoKind, patch: Record<string, unknown>): void {
  const t = panelTarget(editor, kind);
  if (!t) {
    setOverlayTemplate(editor, kind, patch as never);
    return;
  }
  const d = vectorDrafts(editor);
  const base = d.overlay && d.overlay.id === t.id && d.hidden.has(t.id) ? d.overlay : t;
  const next = patched(base, patch);
  setOverlayDraft(editor, next);
  setHiddenVectors(editor, [t.id]);
}

/** Apply a field change (and any running preview) to the target: ONE undo step. With no target
 * the template takes it. */
export async function commitOverlayField(editor: Editor, kind: CartoKind, patch: Record<string, unknown> = {}, label?: string): Promise<boolean> {
  const t = panelTarget(editor, kind);
  const d = vectorDrafts(editor);
  let draft: OverlayItem | null = null;
  if (d.overlay && t && d.overlay.id === t.id && d.hidden.has(t.id)) draft = d.overlay;
  if (draft || d.hidden.size) {
    setOverlayDraft(editor, null);
    setHiddenVectors(editor, null);
  }
  if (!t) {
    if (Object.keys(patch).length) setOverlayTemplate(editor, kind, patch as never);
    return false;
  }
  const next = patched(draft ?? t, patch);
  const field = Object.keys(patch)[0];
  return updateOverlay(editor, next, label ?? `Change ${OVERLAY_KIND_LABEL[t.kind].toLowerCase()}${field ? ` ${field.replace(/([A-Z])/g, ' $1').toLowerCase()}` : ''}`);
}

// ------------------------------------------------------------------------------ geometry edits (pure)

export function overlayCentre(o: OverlayItem, ctx: OverlayContext): { x: number; y: number } {
  switch (o.kind) {
    case 'box':
    case 'trace':
      return { x: o.cx, y: o.cy };
    case 'compass':
    case 'windrose':
      return { x: o.x, y: o.y };
    case 'scaleBar':
      return { x: o.x + scaleBarLength(o, ctx.perPixel) / 2, y: o.y };
    case 'frame':
      return { x: ctx.canvasWidth / 2, y: ctx.canvasHeight / 2 };
  }
}

export function translateOverlay<T extends OverlayItem>(o: T, dx: number, dy: number): T {
  switch (o.kind) {
    case 'box':
    case 'trace':
      return { ...o, cx: o.cx + dx, cy: o.cy + dy };
    case 'compass':
    case 'windrose':
    case 'scaleBar':
      return { ...o, x: o.x + dx, y: o.y + dy };
    default:
      return o;
  }
}

function rotated<T extends OverlayItem & { rot?: number }>(o: T, rot: number): T {
  let r = Math.atan2(Math.sin(rot), Math.cos(rot));
  if (Math.abs(r) < 1e-9) r = 0;
  const next = { ...o };
  if (r) next.rot = r;
  else delete next.rot;
  return next;
}

export type OverlayHandle =
  | { kind: 'resize'; hx: number; hy: number; x: number; y: number }
  | { kind: 'rotate'; x: number; y: number }
  | { kind: 'radius'; x: number; y: number }
  | { kind: 'length'; x: number; y: number };

const asShape = (b: BoxItem): ShapeItem => ({ id: b.id, layer: b.layer, kind: 'rect', points: [], box: { cx: b.cx, cy: b.cy, rx: b.rx, ry: b.ry, rot: b.rot }, fill: { material: null, colour: '#000000', opacity: 1 } });

/** The trace image's half-extents, image px (its natural size x `scale`). */
export function traceRadii(t: TraceItem): { rx: number; ry: number } {
  const s = traceSize(t.assetId);
  return { rx: (s.w * t.scale) / 2, ry: (s.h * t.scale) / 2 };
}

const asTraceShape = (t: TraceItem): ShapeItem => {
  const { rx, ry } = traceRadii(t);
  return { id: t.id, layer: t.layer, kind: 'rect', points: [], box: { cx: t.cx, cy: t.cy, rx, ry, rot: t.rot }, fill: { material: null, colour: '#000000', opacity: 1 } };
};

/** Plan/11 UI4 (W13): a handle drag on a trace image. A trace keeps ONE uniform `scale` - there
 * is no rx / ry on the item - so every handle scales it evenly about the opposite corner or edge,
 * and the picture can never be squashed (which is what you want of a thing you trace over). */
export function resizeTrace(t: TraceItem, h: { hx: number; hy: number }, x: number, y: number): TraceItem {
  const { rx, ry } = traceRadii(t);
  if (rx <= 0 || ry <= 0) return t;
  const r = t.rot ?? 0;
  const c = Math.cos(r);
  const sn = Math.sin(r);
  const lx = (x - t.cx) * c + (y - t.cy) * sn;
  const ly = -(x - t.cx) * sn + (y - t.cy) * c;
  const kx = h.hx !== 0 ? Math.abs(lx + h.hx * rx) / (2 * rx) : 0;
  const ky = h.hy !== 0 ? Math.abs(ly + h.hy * ry) / (2 * ry) : 0;
  const k = Math.max(kx, ky, 1e-4);
  const ox = h.hx * rx * (k - 1);
  const oy = h.hy * ry * (k - 1);
  return { ...t, cx: t.cx + ox * c - oy * sn, cy: t.cy + ox * sn + oy * c, scale: Math.min(1024, t.scale * k) };
}

/** The handles a selected item shows (`rotateOffset` world px from its top to the knob). */
export function overlayHandles(o: OverlayItem, ctx: OverlayContext, rotateOffset: number): OverlayHandle[] {
  switch (o.kind) {
    case 'box':
      return shapeHandles(asShape(o), rotateOffset) as OverlayHandle[];
    // W13: 8 scale handles and a rotate knob, exactly like a box.
    case 'trace':
      return shapeHandles(asTraceShape(o), rotateOffset) as OverlayHandle[];
    case 'compass': {
      const r = o.size / 2;
      const c = Math.cos(o.rot ?? 0), s = Math.sin(o.rot ?? 0);
      const at = (lx: number, ly: number) => ({ x: o.x + lx * c - ly * s, y: o.y + lx * s + ly * c });
      const out: OverlayHandle[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([hx, hy]) => ({ kind: 'resize', hx, hy, ...at(hx * r, hy * r) }));
      out.push({ kind: 'rotate', ...at(0, -r - rotateOffset) });
      return out;
    }
    case 'windrose': {
      const r = o.rot ?? 0;
      const hub = Math.max(o.innerRadius, o.lineWidth * 6, 24);
      // The radius handle sits on the "north" ray at the outer radius, clamped onto the canvas
      // view distance so it stays reachable (the default reaches past the map edge).
      const reach = Math.min(o.outerRadius, Math.max(hub * 2, Math.min(ctx.canvasWidth, ctx.canvasHeight) * 0.25));
      return [
        { kind: 'rotate', x: o.x + Math.sin(r) * (hub + rotateOffset), y: o.y - Math.cos(r) * (hub + rotateOffset) },
        { kind: 'radius', x: o.x + Math.cos(r) * reach, y: o.y + Math.sin(r) * reach },
      ];
    }
    case 'scaleBar':
      return [{ kind: 'length', x: o.x + scaleBarLength(o, ctx.perPixel), y: o.y }];
    default:
      return [];
  }
}

export function hitOverlayHandle(o: OverlayItem, ctx: OverlayContext, x: number, y: number, tol: number, rotateOffset: number): OverlayHandle | null {
  let best: OverlayHandle | null = null;
  let bestD = Infinity;
  for (const h of overlayHandles(o, ctx, rotateOffset)) {
    const d = Math.hypot(h.x - x, h.y - y);
    if (d <= tol && d < bestD) {
      best = h;
      bestD = d;
    }
  }
  return best;
}

export interface HandleDrag {
  /** Pointer now, and where the drag started. */
  x: number;
  y: number;
  x0: number;
  y0: number;
  shift: boolean;
  alt: boolean;
}

/** The item a handle drag produces from `o`. Rotations: Shift = 15° steps. Scale bar length:
 * nice numbers of units per segment unless Alt. */
export function applyOverlayHandle(o: OverlayItem, h: OverlayHandle, d: HandleDrag, ctx: OverlayContext): OverlayItem {
  if (h.kind === 'rotate' && (o.kind === 'box' || o.kind === 'compass' || o.kind === 'windrose' || o.kind === 'trace')) {
    const c = overlayCentre(o, ctx);
    const base = o.rot ?? 0;
    let ang = base + Math.atan2(d.y - c.y, d.x - c.x) - Math.atan2(d.y0 - c.y, d.x0 - c.x);
    if (d.shift) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
    return rotated(o, ang);
  }
  if (h.kind === 'resize' && o.kind === 'trace') return resizeTrace(o, h, d.x, d.y);
  if (h.kind === 'resize' && o.kind === 'box') {
    const b = resizeBox(asShape(o), h.hx, h.hy, d.x, d.y, d.shift).box!;
    return { ...o, cx: b.cx, cy: b.cy, rx: b.rx, ry: b.ry };
  }
  if (h.kind === 'resize' && o.kind === 'compass') {
    const r = o.rot ?? 0;
    const c = Math.cos(r), s = Math.sin(r);
    const lx = (d.x - o.x) * c + (d.y - o.y) * s;
    const ly = -(d.x - o.x) * s + (d.y - o.y) * c;
    return { ...o, size: Math.max(16, 2 * Math.max(Math.abs(lx), Math.abs(ly))) };
  }
  if (h.kind === 'radius' && o.kind === 'windrose') {
    const dist = Math.hypot(d.x - o.x, d.y - o.y);
    // Dragged from the clamped handle: scale the radius by how far the pointer moved out.
    const startDist = Math.max(1, Math.hypot(d.x0 - o.x, d.y0 - o.y));
    const outer = Math.max(o.innerRadius + 1, o.outerRadius * (dist / startDist));
    return { ...o, outerRadius: Math.round(outer) };
  }
  if (h.kind === 'length' && o.kind === 'scaleBar') {
    const len = Math.max(8, d.x - o.x);
    const per = (len * ctx.perPixel) / o.segments;
    const segmentUnits = d.alt ? Math.max(0.01, Math.round(per * 100) / 100) : niceNumber(per);
    return { ...o, segmentUnits };
  }
  return o;
}

// ------------------------------------------------------------------------------ snapping

function outlineBounds(o: OverlayItem, ctx: OverlayContext): AABB {
  const xy = overlayGeometry(o, ctx).outline;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < xy.length; i += 2) {
    minX = Math.min(minX, xy[i]);
    maxX = Math.max(maxX, xy[i]);
    minY = Math.min(minY, xy[i + 1]);
    maxY = Math.max(maxY, xy[i + 1]);
  }
  return { minX, minY, maxX, maxY };
}

/** The edge margin items snap to: inside the frame when there is one, plus 1.5 % of the long edge. */
export function edgeInset(editor: Editor): number {
  const ctx = overlayCtx(editor);
  const pad = longEdge(ctx) * 0.015;
  const f = frameOf(editor.doc.overlays);
  if (!f) return pad;
  const m = frameMargins(f, ctx);
  return Math.max(m.top, m.right, m.bottom, m.left) + pad;
}

/** Snap a placed / dragged item so its bounds touch the edge margins, or its centre the canvas
 * centre lines, per axis within `tol`. */
export function snapOverlay<T extends OverlayItem>(editor: Editor, o: T, tol: number): T {
  if (o.kind === 'frame' || o.kind === 'trace') return o;
  const ctx = overlayCtx(editor);
  const b = outlineBounds(o, ctx);
  const inset = edgeInset(editor);
  const W = ctx.canvasWidth;
  const H = ctx.canvasHeight;
  const best = (cands: number[]) => {
    let d = 0;
    let bd = Infinity;
    for (const c of cands) if (Math.abs(c) <= tol && Math.abs(c) < bd) {
      bd = Math.abs(c);
      d = c;
    }
    return d;
  };
  const dx = best([inset - b.minX, W - inset - b.maxX, W / 2 - (b.minX + b.maxX) / 2]);
  const dy = best([inset - b.minY, H - inset - b.maxY, H / 2 - (b.minY + b.maxY) / 2]);
  return dx || dy ? translateOverlay(o, dx, dy) : o;
}

/** A new item of a Cartography mode centred at (x, y) (the scale bar's middle there). */
export function placedItem(editor: Editor, mode: CartoMode, x: number, y: number, layer: string): OverlayItem | null {
  const ctx = overlayCtx(editor);
  const t = overlayTemplate(editor, mode) as Record<string, unknown>;
  const raw: Record<string, unknown> = { ...t, kind: mode, id: `${mode}-draft`, layer, x, y };
  if (mode === 'scaleBar') raw.x = x - scaleBarLength({ segments: Number(t.segments ?? 4), segmentUnits: Number(t.segmentUnits ?? 10) }, ctx.perPixel) / 2;
  return normalizeOverlay(raw);
}
