/** Label actions (Phase 6, Plan/03 §8, Plan/06 X / U3 / U10 / U11 / U12): ONE module shared by the
 * label tool (X), its options panel, the in-place text editor, the right-click menu and the
 * automation commands, so a key, a click and an AI edit are the same code.
 *
 *   - UI state (`labelUi`): the selected label, the active preset, the next label's style
 *     overrides, the in-place edit session, the clipboards. Never journaled; one per editor
 *     (WeakMap). It follows the editor's vector deltas, so an undone label drops out.
 *   - Every document edit is `editVector('labels', ...)` - one undo step with a readable name; drags
 *     are vector strokes. Presets are `editor.patch(['labelPresets'])` (one DocPatch step).
 *   - In-place editing writes NOTHING per keystroke: the edited copy is a draft
 *     (`setLabelDraft`) over the hidden original (`setHiddenVectors`); Enter / click-away commits
 *     ONE `editVector`, Esc drops it. An empty text deletes the label.
 *   - Snapping (U11): the anchor snaps to grid cell centres when the grid is shown, and to path
 *     ends / middles and territory centres within ~10 screen px. Callers pass `snap: false` for Alt.
 *
 * Pure apart from the Editor it is handed. `labelActions.test.ts`. */
import { allLayers, findLayer } from '../document/createDocument';
import { DEFAULT_LINE_HEIGHT, NAME_KINDS, WD_REFERENCE_WIDTH, normalizeLabel, normalizePreset, presetStyle, type LabelItem, type LabelPreset, type NameKind } from '../document/labels';
import { compareZ, newVectorId, type PathItem, type RegionItem } from '../document/vector';
import type { Editor } from '../Editor';
import { syncFeatureFromLabel } from '../atlas/featureActions';
import { findLabelPreset, mapLabelPresets } from '../theme/labelPresets';
import { setHiddenVectors, setLabelDraft, vectorDrafts } from '../vector/drafts';
import { pathGeometry, regionGeometry } from '../vector/geometry';
import { cumulativeLengths } from '../vector/spline';
import { ensureVectorLayer } from '../vector/vectorLayers';
import { labelLayout, pointAt } from './layout';

export const LABEL_TOOL_ID = 'label';
/** Screen px: handle grab radius, snap radius, and the knobs' distance from the text box. */
export const LABEL_HANDLE_PX = 8;
export const LABEL_SNAP_PX = 10;
export const LABEL_ROTATE_PX = 26;
export const LABEL_CURVE_PX = 22;

/** The style fields "copy style" carries and a preset sets (not position, text, shape or order). */
export const LABEL_STYLE_KEYS = ['font', 'size', 'colour', 'opacity', 'align', 'letterSpacing', 'lineHeight', 'outline', 'glow', 'shadow'] as const;
export type LabelStyleKey = (typeof LABEL_STYLE_KEYS)[number];
export type LabelStyle = Pick<LabelItem, 'font' | 'size' | 'colour'> & Partial<Pick<LabelItem, Exclude<LabelStyleKey, 'font' | 'size' | 'colour'>>>;

/** A change to a label: a key set to undefined / null is removed (back to its default). */
export type LabelPatch = { [K in keyof Omit<LabelItem, 'id'>]?: LabelItem[K] | null };

// ------------------------------------------------------------------------------ UI state

export interface LabelEditSession {
  /** The label being typed (a new label's id is fresh; nothing is in the document yet). */
  id: string;
  isNew: boolean;
  /** Everything but the text (the options panel restyles it while typing). */
  base: LabelItem;
  text: string;
  selStart: number;
  selEnd: number;
}

export interface LabelUiState {
  selected: string | null;
  /** The preset new labels use; null = the map's default. */
  presetId: string | null;
  /** Style fields the user changed with no label selected: applied on top of the preset. */
  overrides: Partial<LabelStyle>;
  edit: LabelEditSession | null;
  /** A slider being dragged on the selected label: the patch shown as a draft until commit. */
  preview: { id: string; patch: LabelPatch } | null;
  /** "Fit to path": the next click on a path / territory fits the selected label to it. */
  picking: boolean;
  clipboard: LabelItem | null;
  styleClipboard: LabelStyle | null;
  /** Name generator seed (Reroll bumps it). */
  nameSeed: number;
  /** Bumped when the in-place editor should (re)take keyboard focus. */
  focusRequest: number;
  /** Bumped on every change the overlay / editor redraws for. */
  version: number;
}

const uiStates = new WeakMap<Editor, LabelUiState>();

export function labelUi(editor: Editor): LabelUiState {
  let s = uiStates.get(editor);
  if (!s) {
    const state: LabelUiState = { selected: null, presetId: null, overrides: {}, edit: null, preview: null, picking: false, clipboard: null, styleClipboard: null, nameSeed: 1, focusRequest: 0, version: 0 };
    s = state;
    uiStates.set(editor, s);
    editor.onVector((coll, delta) => {
      if (coll !== null && delta !== null && coll !== 'labels') return;
      let changed = false;
      if (state.selected && !editor.vectorItem('labels', state.selected)) {
        state.selected = null;
        changed = true;
      }
      // An edited label that vanished under the session (undo of its creation): end the session.
      if (state.edit && !state.edit.isNew && !editor.vectorItem('labels', state.edit.id)) {
        state.edit = null;
        setLabelDraft(editor, null);
        setHiddenVectors(editor, null);
        changed = true;
      }
      state.version++;
      if (changed) editor.emit();
    });
  }
  return s;
}

function bump(editor: Editor, emit = true): void {
  labelUi(editor).version++;
  if (emit) editor.emit();
}

export function selectedLabel(editor: Editor): LabelItem | undefined {
  const id = labelUi(editor).selected;
  return id ? editor.vectorItem('labels', id) : undefined;
}

export function selectLabel(editor: Editor, id: string | null): void {
  const s = labelUi(editor);
  if (s.selected === id) return;
  s.selected = id;
  s.picking = false;
  bump(editor);
}

// ------------------------------------------------------------------------------ presets and style

/** The map's default preset for new labels: Town on an atlas (Wonderdraft's default), Room on a
 * battlemap, else the first. */
export function defaultPresetId(editor: Editor): string {
  const ps = mapLabelPresets(editor.doc);
  const want = editor.doc.mode === 'battlemap' ? 'room' : 'town';
  return (ps.find((p) => p.id === want) ?? ps[0])?.id ?? 'town';
}

export function activePreset(editor: Editor): LabelPreset {
  const ps = mapLabelPresets(editor.doc);
  return findLabelPreset(editor.doc, labelUi(editor).presetId ?? undefined) ?? ps.find((p) => p.id === defaultPresetId(editor)) ?? ps[0];
}

export function setActivePreset(editor: Editor, id: string | null): void {
  const s = labelUi(editor);
  s.presetId = id;
  s.overrides = {};
  bump(editor);
}

/** The style (and preset / curve) a new label gets. */
export function newLabelStyle(editor: Editor): Omit<LabelItem, 'id' | 'layer' | 'text' | 'x' | 'y'> {
  const s = labelUi(editor);
  const base = presetStyle(activePreset(editor), editor.doc.canvas);
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(s.overrides)) {
    if (v === undefined || v === null) delete out[k];
    else out[k] = v;
  }
  return out as Omit<LabelItem, 'id' | 'layer' | 'text' | 'x' | 'y'>;
}

/** A label's style fields (for copy style, save as preset). */
export function styleOf(item: LabelItem): LabelStyle {
  const out: Record<string, unknown> = {};
  for (const k of LABEL_STYLE_KEYS) if (item[k] !== undefined && item[k] !== null) out[k] = item[k];
  return out as LabelStyle;
}

/** The label with `patch` applied and normalised (null when that leaves it invalid). */
export function applyLabelPatch(item: LabelItem, patch: LabelPatch): LabelItem | null {
  const next: Record<string, unknown> = { ...item };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null) delete next[k];
    else next[k] = v;
  }
  return normalizeLabel(next);
}

/** A style as a patch that also clears the style keys the style doesn't set. */
function stylePatch(style: Partial<LabelStyle>, full: boolean): LabelPatch {
  const p: LabelPatch = {};
  if (full) for (const k of LABEL_STYLE_KEYS) if (!(k in style)) (p as Record<string, unknown>)[k] = null;
  return { ...p, ...style };
}

/** A preset from a style: sizes converted back to WD px at the 1920 reference width. */
export function presetFromStyle(editor: Editor, id: string, name: string, style: LabelStyle, extra: { nameKind?: NameKind; curve?: number } = {}): LabelPreset | null {
  const k = WD_REFERENCE_WIDTH / Math.max(editor.doc.canvas.width, editor.doc.canvas.height);
  const raw: Record<string, unknown> = {
    id,
    name,
    font: style.font,
    size: Math.max(1, Math.round(style.size * k * 10) / 10),
    colour: style.colour,
    opacity: style.opacity,
    letterSpacing: style.letterSpacing,
    outline: style.outline ? { ...style.outline, width: Math.round(style.outline.width * k * 100) / 100 } : null,
    glow: style.glow ? { ...style.glow, width: Math.round(style.glow.width * k * 100) / 100 } : null,
    shadow: style.shadow ?? null,
    curve: extra.curve,
    nameKind: extra.nameKind,
  };
  return normalizePreset(raw);
}

/** The map's own presets (doc.labelPresets). */
export function ownPresets(editor: Editor): LabelPreset[] {
  return editor.doc.labelPresets ?? [];
}

/** True for a preset stored on this map (a new one, or an edited theme preset). */
export function isOwnPreset(editor: Editor, id: string): boolean {
  return ownPresets(editor).some((p) => p.id === id);
}

/** True when deleting the map's copy brings back a theme preset of the same id. */
export function presetShadowsTheme(editor: Editor, id: string): boolean {
  const doc = { ...editor.doc, labelPresets: undefined };
  return mapLabelPresets(doc).some((p) => p.id === id);
}

function writePresets(editor: Editor, label: string, presets: LabelPreset[]): Promise<void> {
  return editor.patch(label, [{ path: ['labelPresets'], value: presets.length ? presets : undefined }]);
}

function slugId(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 32) || 'preset'
  );
}

/** Save `style` as a new map preset named `name` (ONE undo step); it becomes the active preset. */
export async function savePreset(editor: Editor, name: string, style: LabelStyle, nameKind?: NameKind): Promise<LabelPreset | null> {
  const taken = new Set(mapLabelPresets(editor.doc).map((p) => p.id));
  const base = `my-${slugId(name)}`;
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  const p = presetFromStyle(editor, id, name.trim() || 'My preset', style, { nameKind: nameKind ?? activePreset(editor).nameKind });
  if (!p) return null;
  await writePresets(editor, `Save label preset "${p.name}"`, [...ownPresets(editor), p]);
  setActivePreset(editor, id);
  return p;
}

/** Overwrite preset `id` with `style` (a theme preset gets a map copy that overrides it). Keeps its
 * name, name kind and curve. ONE undo step. Existing labels keep their look (presets don't restyle). */
export async function updatePreset(editor: Editor, id: string, style: LabelStyle): Promise<LabelPreset | null> {
  const cur = findLabelPreset(editor.doc, id);
  if (!cur) return null;
  const p = presetFromStyle(editor, id, cur.name, style, { nameKind: cur.nameKind, curve: cur.curve });
  if (!p) return null;
  const own = ownPresets(editor);
  const next = own.some((q) => q.id === id) ? own.map((q) => (q.id === id ? p : q)) : [...own, p];
  await writePresets(editor, `Update label preset "${p.name}"`, next);
  if (labelUi(editor).presetId === id) setActivePreset(editor, id);
  return p;
}

/** Remove the map's own preset `id` (a theme preset it overrode comes back). ONE undo step. */
export async function deletePreset(editor: Editor, id: string): Promise<boolean> {
  const own = ownPresets(editor);
  const cur = own.find((p) => p.id === id);
  if (!cur) return false;
  await writePresets(editor, `Delete label preset "${cur.name}"`, own.filter((p) => p.id !== id));
  if (labelUi(editor).presetId === id && !findLabelPreset(editor.doc, id)) setActivePreset(editor, null);
  return true;
}

/** The name kind for a label: its preset's, else the active preset's, else settlement. */
export function nameKindFor(editor: Editor, item?: LabelItem | null): NameKind {
  const p = item?.preset ? findLabelPreset(editor.doc, item.preset) : undefined;
  return p?.nameKind ?? activePreset(editor).nameKind ?? 'settlement';
}

export const NAME_KIND_LABEL: Record<NameKind, string> = {
  country: 'Country',
  region: 'Region',
  settlement: 'Settlement',
  building: 'Building',
  tavern: 'Tavern',
  dungeon: 'Dungeon',
  water: 'Water',
  terrain: 'Terrain',
  person: 'Person',
};
export { NAME_KINDS };

// ------------------------------------------------------------------------------ queries

export function visibleLabelLayers(editor: Editor): Set<string> {
  return new Set(allLayers(editor.doc).filter((l) => l.kind === 'labels' && l.visible).map((l) => l.id));
}

/** The topmost label under (x, y) within `tol` px, on a visible labels layer. */
export function hitLabel(editor: Editor, x: number, y: number, tol: number): LabelItem | null {
  const hits = editor.vectorIndex.hitTest(x, y, tol, { coll: 'labels', layers: visibleLabelLayers(editor) });
  return (hits[0]?.item as LabelItem | undefined) ?? null;
}

export function labelsOnLayer(editor: Editor, layerId: string): LabelItem[] {
  return editor.doc.labels.filter((l) => l.layer === layerId).sort(compareZ);
}

function topZ(editor: Editor, layerId: string): number | undefined {
  let z: number | undefined;
  for (const l of editor.doc.labels) if (l.layer === layerId) z = Math.max(z ?? -Infinity, l.z ?? 0);
  return z;
}

/** World px for a screen-px tolerance at the current zoom. */
export function worldPx(editor: Editor, screenPx: number): number {
  return screenPx / Math.max(1e-6, editor.camera.zoom);
}

export function labelLayerName(editor: Editor, l: LabelItem): string {
  return findLayer(editor.doc, l.layer)?.name ?? l.layer;
}

// ------------------------------------------------------------------------------ snapping (U11)

export interface LabelSnap {
  x: number;
  y: number;
  to: 'grid' | 'path' | 'territory' | null;
}

/** Snap a label anchor: path ends / middles and territory centres within `tol` (nearest wins),
 * else the centre of the grid cell when the grid is shown and the point is within `tol` of it. */
export function snapLabelPoint(editor: Editor, x: number, y: number, tol: number): LabelSnap {
  let best: { x: number; y: number; d: number; to: LabelSnap['to'] } | null = null;
  const consider = (px: number, py: number, to: LabelSnap['to']) => {
    const d = Math.hypot(px - x, py - y);
    if (d <= tol && (!best || d < best.d)) best = { x: px, y: py, d, to };
  };
  const near = { minX: x - tol, minY: y - tol, maxX: x + tol, maxY: y + tol };
  for (const e of editor.vectorIndex.search(near, 'paths')) {
    const p = e.item as PathItem;
    const pts = p.points;
    if (!p.closed) {
      consider(pts[0], pts[1], 'path');
      consider(pts[pts.length - 2], pts[pts.length - 1], 'path');
    }
    const g = pathGeometry(p);
    const total = g.cum[g.cum.length - 1] ?? 0;
    if (total > 0) {
      const m = pointAt(g.line, g.cum, total / 2);
      consider(m.x, m.y, 'path');
    }
  }
  // Territory centres: a big territory's centre is far from its bounds edge, so search by a
  // point query widened to the territory (rbush hits any whose bounds contain the point).
  for (const e of editor.vectorIndex.search({ minX: x, minY: y, maxX: x, maxY: y }, 'regions')) {
    const c = territoryCentre(e.item as RegionItem);
    consider(c.x, c.y, 'territory');
  }
  if (best) {
    const b = best as { x: number; y: number; to: LabelSnap['to'] };
    return { x: b.x, y: b.y, to: b.to };
  }
  const g = editor.doc.canvas.grid;
  if (g.visible && g.kind === 'square' && g.pxPerSquare >= 4) {
    const s = g.pxPerSquare;
    const ox = g.offsetX ?? 0;
    const oy = g.offsetY ?? 0;
    const cx = Math.floor((x - ox) / s) * s + s / 2 + ox;
    const cy = Math.floor((y - oy) / s) * s + s / 2 + oy;
    if (Math.hypot(cx - x, cy - y) <= Math.max(tol, s / 4)) return { x: cx, y: cy, to: 'grid' };
  }
  return { x, y, to: null };
}

/** The visual centre of a territory: its area centroid (bounds centre for a degenerate one). */
export function territoryCentre(r: RegionItem): { x: number; y: number } {
  const o = regionGeometry(r).outline;
  let a = 0;
  let cx = 0;
  let cy = 0;
  const n = o.length >> 1;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const cross = o[2 * i] * o[2 * j + 1] - o[2 * j] * o[2 * i + 1];
    a += cross;
    cx += (o[2 * i] + o[2 * j]) * cross;
    cy += (o[2 * i + 1] + o[2 * j + 1]) * cross;
  }
  if (Math.abs(a) < 1e-6) {
    const b = regionGeometry(r).bounds;
    return { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
  }
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

// ------------------------------------------------------------------------------ geometry (pure)

/** The label's own frame: rotation and the local box of its text cells (unrotated, relative to
 * the anchor). Straight and arc labels rotate by `rotation`; a spline label's frame is axis-aligned. */
export function labelFrame(item: LabelItem): { rot: number; minX: number; minY: number; maxX: number; maxY: number } {
  const rot = item.spline ? 0 : (item.rotation ?? 0);
  const L = labelLayout(item);
  const c = Math.cos(-rot);
  const s = Math.sin(-rot);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const cells = L.cells;
  for (let i = 0; i < cells.length; i += 2) {
    const dx = cells[i] - item.x;
    const dy = cells[i + 1] - item.y;
    const lx = dx * c - dy * s;
    const ly = dx * s + dy * c;
    if (lx < minX) minX = lx;
    if (lx > maxX) maxX = lx;
    if (ly < minY) minY = ly;
    if (ly > maxY) maxY = ly;
  }
  if (!Number.isFinite(minX)) {
    const h = ((item.lineHeight ?? DEFAULT_LINE_HEIGHT) * item.size) / 2;
    return { rot, minX: -h / 2, minY: -h, maxX: h / 2, maxY: h };
  }
  return { rot, minX, minY, maxX, maxY };
}

/** Local (frame) point to image px. */
export function frameToWorld(item: LabelItem, rot: number, lx: number, ly: number): { x: number; y: number } {
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return { x: item.x + lx * c - ly * s, y: item.y + lx * s + ly * c };
}

/** The selection box's four corners (TL, TR, BR, BL), image px. */
export function labelBoxCorners(item: LabelItem, padWorld = 0): number[] {
  const f = labelFrame(item);
  const out: number[] = [];
  for (const [lx, ly] of [
    [f.minX - padWorld, f.minY - padWorld],
    [f.maxX + padWorld, f.minY - padWorld],
    [f.maxX + padWorld, f.maxY + padWorld],
    [f.minX - padWorld, f.maxY + padWorld],
  ]) {
    const p = frameToWorld(item, f.rot, lx, ly);
    out.push(p.x, p.y);
  }
  return out;
}

export type LabelHandle = { kind: 'rotate'; x: number; y: number } | { kind: 'curve'; x: number; y: number } | { kind: 'point'; index: number; x: number; y: number };

/** The handles a selected label shows. Offsets are world px (callers scale screen px by zoom).
 * Straight / arc labels: a rotate knob above the box and a curve knob below it. Spline labels:
 * one handle per control point (the spline carries direction and bend). */
export function labelHandles(item: LabelItem, rotateOffset: number, curveOffset: number): LabelHandle[] {
  if (item.spline) {
    const out: LabelHandle[] = [];
    for (let i = 0; i < item.spline.length; i += 2) out.push({ kind: 'point', index: i >> 1, x: item.x + item.spline[i], y: item.y + item.spline[i + 1] });
    return out;
  }
  const f = labelFrame(item);
  const cx = (f.minX + f.maxX) / 2;
  return [
    { kind: 'rotate', ...frameToWorld(item, f.rot, cx, f.minY - rotateOffset) },
    { kind: 'curve', ...frameToWorld(item, f.rot, cx, f.maxY + curveOffset) },
  ];
}

export function hitLabelHandle(item: LabelItem, x: number, y: number, tol: number, rotateOffset: number, curveOffset: number): LabelHandle | null {
  let best: LabelHandle | null = null;
  let bestD = Infinity;
  for (const h of labelHandles(item, rotateOffset, curveOffset)) {
    const d = Math.hypot(h.x - x, h.y - y);
    if (d <= tol && d < bestD) {
      best = h;
      bestD = d;
    }
  }
  return best;
}

/** Rotation from a rotate-knob drag: the angle of the pointer about the anchor, 0 = knob straight
 * up. `snap` (Shift) = 15° steps. Normalised to (-π, π]. */
export function rotationFromPointer(item: LabelItem, x: number, y: number, snap: boolean): number {
  let a = Math.atan2(y - item.y, x - item.x) + Math.PI / 2;
  if (snap) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
  a = Math.atan2(Math.sin(a), Math.cos(a));
  return Math.abs(a) < 1e-9 ? 0 : a;
}

/** Curvature from a curve-knob drag: dragging up by half the text's width bends it fully "∩" (+1),
 * down fully "∪" (-1); the start value is `c0`. */
export function curveFromDrag(item: LabelItem, c0: number, x0: number, y0: number, x: number, y: number): number {
  const f = labelFrame(item);
  const rot = f.rot;
  // Pointer movement along the frame's y axis.
  const dy = -(x - x0) * Math.sin(rot) + (y - y0) * Math.cos(rot);
  const half = Math.max(1, (f.maxX - f.minX) / 2);
  const c = Math.max(-1, Math.min(1, c0 - dy / half));
  return Math.abs(c) < 0.02 ? 0 : Math.round(c * 1000) / 1000;
}

/** Reduce a long polyline to at most `max` points spread evenly by arc length (ends kept). */
function thinPolyline(xy: readonly number[], max: number): number[] {
  const n = xy.length >> 1;
  if (n <= max) return xy.slice();
  const cum = cumulativeLengths(xy);
  const total = cum[cum.length - 1] ?? 0;
  const out: number[] = [];
  for (let i = 0; i < max; i++) {
    const p = pointAt(xy, cum, (total * i) / (max - 1));
    out.push(p.x, p.y);
  }
  return out;
}

/** A label spline from a curve's points: anchored at its arc-length middle, points relative to
 * that, reversed when it runs right to left (text is never upside down). */
export function splineFromCurve(points: readonly number[]): { x: number; y: number; spline: number[] } | null {
  if (points.length < 4) return null;
  let pts = thinPolyline(points, 24);
  if (pts[0] > pts[pts.length - 2]) {
    const rev: number[] = [];
    for (let i = pts.length - 2; i >= 0; i -= 2) rev.push(pts[i], pts[i + 1]);
    pts = rev;
  }
  const cum = cumulativeLengths(pts);
  const total = cum[cum.length - 1] ?? 0;
  if (total < 1) return null;
  const mid = pointAt(pts, cum, total / 2);
  const x = Math.round(mid.x * 100) / 100;
  const y = Math.round(mid.y * 100) / 100;
  const spline = pts.map((v, i) => Math.round((v - (i & 1 ? y : x)) * 100) / 100);
  return { x, y, spline };
}

/** A territory's "spine": a gently arched line through its centroid along its long axis, about
 * 70 % of its extent - the cartographer's way to letter a region. */
export function territorySpine(r: RegionItem): number[] {
  const o = regionGeometry(r).outline;
  const c = territoryCentre(r);
  // Principal axis from the outline's second moments.
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  const n = o.length >> 1;
  for (let i = 0; i < n; i++) {
    const dx = o[2 * i] - c.x;
    const dy = o[2 * i + 1] - c.y;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  let ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  // Read left to right: keep the axis within ±90° of +x.
  if (Math.cos(ang) < 0) ang += Math.PI;
  const ux = Math.cos(ang);
  const uy = Math.sin(ang);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const t = (o[2 * i] - c.x) * ux + (o[2 * i + 1] - c.y) * uy;
    lo = Math.min(lo, t);
    hi = Math.max(hi, t);
  }
  const half = ((hi - lo) / 2) * 0.7;
  const mid = (hi + lo) / 2;
  const sag = half * 0.12; // a slight arch upwards (normal points "up" relative to reading direction)
  const nx = uy;
  const ny = -ux;
  const at = (t: number, bend: number) => [c.x + ux * (mid + t) + nx * bend, c.y + uy * (mid + t) + ny * bend];
  return [...at(-half, 0), ...at(0, sag), ...at(half, 0)];
}

/** The fitted label: `item` given the shape of a path / territory (its own copy, no link). */
export function fitLabelTo(item: LabelItem, source: { coll: 'paths'; item: PathItem } | { coll: 'regions'; item: RegionItem }): LabelItem | null {
  const pts = source.coll === 'paths' ? source.item.points : territorySpine(source.item);
  const fit = splineFromCurve(pts);
  if (!fit) return null;
  return applyLabelPatch(item, { x: fit.x, y: fit.y, spline: fit.spline, curve: null, rotation: null });
}

// ------------------------------------------------------------------------------ edits

export interface NewLabel {
  text: string;
  x: number;
  y: number;
  layer?: string;
  /** Preset id; default the active preset. */
  preset?: string;
  style?: Partial<LabelStyle>;
  curve?: number;
  rotation?: number;
  spline?: number[];
  z?: number;
}

/** Build (don't write) a label: preset style, then `style`, on top of its layer. */
export function buildLabel(editor: Editor, layer: string, init: NewLabel): LabelItem | null {
  const preset = init.preset ? findLabelPreset(editor.doc, init.preset) : undefined;
  const base = preset ? presetStyle(preset, editor.doc.canvas) : newLabelStyle(editor);
  const top = topZ(editor, layer);
  const raw: Record<string, unknown> = { ...base, ...(init.style ?? {}), id: newVectorId('labels'), layer, text: init.text, x: init.x, y: init.y, z: init.z ?? (top === undefined ? 0 : Math.floor(top) + 1) };
  if (init.curve !== undefined) raw.curve = init.curve;
  if (init.rotation !== undefined) raw.rotation = init.rotation;
  if (init.spline) {
    raw.spline = init.spline;
    delete raw.curve;
  }
  return normalizeLabel(raw);
}

/** Add a label (ONE undo step; a "Labels" layer first if the map has none) and select it. */
export async function addLabel(editor: Editor, init: NewLabel, label = 'Add label'): Promise<LabelItem | null> {
  const layer = init.layer ?? (await ensureVectorLayer(editor, 'labels'));
  const item = buildLabel(editor, layer, init);
  if (!item) return null;
  const ok = await editor.editVector('labels', label, { put: [item], remove: [] });
  if (!ok) return null;
  selectLabel(editor, item.id);
  return item;
}

/** Replace a label by `next` (ONE undo step). False when unchanged / invalid / refused. */
export async function putLabel(editor: Editor, next: LabelItem, label: string): Promise<boolean> {
  const cur = editor.vectorItem('labels', next.id);
  const n = normalizeLabel(next);
  if (!cur || !n || JSON.stringify(n) === JSON.stringify(cur)) return false;
  return editor.editVector('labels', label, { put: [n], remove: [] });
}

export function patchLabel(editor: Editor, id: string, patch: LabelPatch, label = 'Edit label'): Promise<boolean> {
  const cur = editor.vectorItem('labels', id);
  if (!cur) return Promise.resolve(false);
  const next = applyLabelPatch(cur, patch);
  return next ? putLabel(editor, next, label) : Promise.resolve(false);
}

export async function deleteLabels(editor: Editor, ids: readonly string[]): Promise<boolean> {
  const have = ids.filter((id) => editor.vectorItem('labels', id));
  if (!have.length) return false;
  return editor.editVector('labels', have.length === 1 ? 'Delete label' : `Delete ${have.length} labels`, { put: [], remove: have });
}

function pasteOffset(editor: Editor): number {
  const g = editor.doc.canvas.grid;
  return g.kind === 'square' && g.visible ? g.pxPerSquare : Math.max(24, Math.round(Math.max(editor.doc.canvas.width, editor.doc.canvas.height) / 256));
}

/** A copy offset by a grid cell (or a little), on top; it becomes the selection. */
export async function duplicateLabel(editor: Editor, id: string, at?: { x: number; y: number }, label = 'Duplicate label'): Promise<LabelItem | null> {
  const l = editor.vectorItem('labels', id) ?? (labelUi(editor).clipboard?.id === id ? labelUi(editor).clipboard : null);
  if (!l) return null;
  const off = pasteOffset(editor);
  const layerOk = !editor.vectorEditBlocker('labels', l.layer);
  const layer = layerOk ? l.layer : await ensureVectorLayer(editor, 'labels');
  const top = topZ(editor, layer) ?? 0;
  const copy: LabelItem = { ...l, id: newVectorId('labels'), layer, x: at ? at.x : l.x + off, y: at ? at.y : l.y + off, z: Math.floor(top) + 1 };
  const ok = await editor.editVector('labels', label, { put: [copy], remove: [] });
  if (!ok) return null;
  selectLabel(editor, copy.id);
  return copy;
}

export function copyLabel(editor: Editor, id: string): boolean {
  const l = editor.vectorItem('labels', id);
  if (!l) return false;
  labelUi(editor).clipboard = l;
  bump(editor);
  return true;
}

export function pasteLabel(editor: Editor, at?: { x: number; y: number }): Promise<LabelItem | null> {
  const c = labelUi(editor).clipboard;
  return c ? duplicateLabel(editor, c.id, at, 'Paste label') : Promise.resolve(null);
}

export function copyLabelStyle(editor: Editor, id: string): boolean {
  const l = editor.vectorItem('labels', id);
  if (!l) return false;
  labelUi(editor).styleClipboard = styleOf(l);
  bump(editor);
  return true;
}

export function pasteLabelStyle(editor: Editor, id: string): Promise<boolean> {
  const st = labelUi(editor).styleClipboard;
  return st ? patchLabel(editor, id, stylePatch(st, true), 'Paste label style') : Promise.resolve(false);
}

/** Restyle a label from a preset (its style, and its curve when the label is straight). */
export function applyPresetToLabel(editor: Editor, id: string, presetId: string): Promise<boolean> {
  const p = findLabelPreset(editor.doc, presetId);
  if (!p) return Promise.resolve(false);
  const st = presetStyle(p, editor.doc.canvas);
  const patch: LabelPatch = stylePatch(styleOf({ ...(st as LabelItem) }), true);
  patch.preset = p.id;
  return patchLabel(editor, id, patch, `Apply preset "${p.name}"`);
}

export type LabelOrder = 'front' | 'forward' | 'backward' | 'back';
const ORDER_LABEL: Record<LabelOrder, string> = { front: 'Bring label to front', forward: 'Bring label forward', backward: 'Send label backward', back: 'Send label to back' };

/** Re-stack a label among its layer's labels (z renumbered 0..n-1 where it changes). */
export async function orderLabel(editor: Editor, id: string, dir: LabelOrder): Promise<boolean> {
  const l = editor.vectorItem('labels', id);
  if (!l) return false;
  const list = labelsOnLayer(editor, l.layer);
  const i = list.findIndex((x) => x.id === id);
  const j = dir === 'front' ? list.length - 1 : dir === 'back' ? 0 : dir === 'forward' ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
  if (i === j) return false;
  const order = list.slice();
  order.splice(i, 1);
  order.splice(j, 0, l);
  const put: LabelItem[] = [];
  order.forEach((it, k) => {
    if ((it.z ?? 0) === k) return;
    const next = { ...it };
    if (k === 0) delete next.z;
    else next.z = k;
    put.push(next);
  });
  return editor.editVector('labels', ORDER_LABEL[dir], { put, remove: [] });
}

export function nudgeLabel(editor: Editor, id: string, dx: number, dy: number): Promise<boolean> {
  const l = editor.vectorItem('labels', id);
  if (!l) return Promise.resolve(false);
  return putLabel(editor, { ...l, x: l.x + dx, y: l.y + dy }, 'Nudge label');
}

/** Straighten: drop the spline and the arc. */
export function straightenLabel(editor: Editor, id: string): Promise<boolean> {
  return patchLabel(editor, id, { spline: null, curve: null }, 'Straighten label');
}

/** Fit a label to a path or territory by id (its shape copied ONCE into the label's spline). */
export function fitLabelToPath(editor: Editor, id: string, targetId: string): Promise<boolean> {
  const l = editor.vectorItem('labels', id);
  if (!l) return Promise.resolve(false);
  const p = editor.vectorItem('paths', targetId);
  const r = p ? undefined : editor.vectorItem('regions', targetId);
  const next = p ? fitLabelTo(l, { coll: 'paths', item: p }) : r ? fitLabelTo(l, { coll: 'regions', item: r }) : null;
  return next ? putLabel(editor, next, p ? 'Fit label to path' : 'Fit label to territory') : Promise.resolve(false);
}

export function setLabelPicking(editor: Editor, on: boolean): void {
  const s = labelUi(editor);
  if (s.picking === on) return;
  s.picking = on;
  bump(editor);
}

/** Why the label can't be edited, or null. */
export function labelBlocker(editor: Editor, l: LabelItem): string | null {
  return editor.vectorEditBlocker('labels', l.layer);
}

// ------------------------------------------------------------------------------ panel edits

/** The label the options panel acts on: the one being typed, else the selection. */
export function panelLabel(editor: Editor): LabelItem | null {
  const s = labelUi(editor);
  if (s.edit) return { ...s.edit.base, text: s.edit.text || ' ' };
  const sel = selectedLabel(editor);
  if (!sel) return null;
  if (s.preview?.id === sel.id) return applyLabelPatch(sel, s.preview.patch) ?? sel;
  return sel;
}

/** The style the panel shows: the panel label's, else the next label's. */
export function panelStyle(editor: Editor): Omit<LabelItem, 'id' | 'layer' | 'text' | 'x' | 'y'> {
  return panelLabel(editor) ?? newLabelStyle(editor);
}

/** The panel's style as a preset-able style (save as / update preset). */
export function panelStyleFields(editor: Editor): LabelStyle {
  return styleOf({ ...panelStyle(editor), id: '', layer: '', text: ' ', x: 0, y: 0 });
}

function patchLabelName(patch: LabelPatch): string {
  const k = Object.keys(patch);
  if (k.includes('font')) return 'Change label font';
  if (k.includes('size')) return 'Change label size';
  if (k.includes('colour')) return 'Change label colour';
  if (k.includes('curve')) return 'Curve label';
  if (k.includes('rotation')) return 'Rotate label';
  if (k.includes('outline')) return 'Change label outline';
  if (k.includes('glow')) return 'Change label glow';
  if (k.includes('shadow')) return 'Change label shadow';
  return 'Edit label';
}

/** Live preview of a panel change (slider drag): the session's base, or a draft of the selected
 * label over its hidden original. No undo step until `commitLabelPanel`. With nothing selected
 * it sets the next label's overrides. */
export function previewLabelPanel(editor: Editor, patch: LabelPatch): void {
  const s = labelUi(editor);
  if (s.edit) {
    const next = applyLabelPatch({ ...s.edit.base, text: 'x' }, patch);
    if (next) s.edit.base = { ...next, text: '' };
    refreshEditDraft(editor);
    bump(editor);
    return;
  }
  const sel = selectedLabel(editor);
  if (!sel) {
    s.overrides = { ...s.overrides, ...(patch as Partial<LabelStyle>) };
    bump(editor);
    return;
  }
  const merged = { ...(s.preview?.id === sel.id ? s.preview.patch : {}), ...patch };
  s.preview = { id: sel.id, patch: merged };
  const draft = applyLabelPatch(sel, merged);
  setLabelDraft(editor, draft);
  setHiddenVectors(editor, draft ? [sel.id] : null);
  bump(editor);
}

/** End a preview: ONE undo step for the selected label (nothing to write while typing - the
 * session's commit writes it). */
export async function commitLabelPanel(editor: Editor): Promise<boolean> {
  const s = labelUi(editor);
  const pv = s.preview;
  s.preview = null;
  if (s.edit) return false;
  const d = vectorDrafts(editor);
  if (pv && d.label && d.label.id === pv.id) {
    setLabelDraft(editor, null);
    setHiddenVectors(editor, null);
  }
  if (!pv) return false;
  const ok = await patchLabel(editor, pv.id, pv.patch, patchLabelName(pv.patch));
  bump(editor);
  return ok;
}

/** A discrete panel change (a select, a toggle): preview + commit = ONE undo step. */
export async function setLabelPanel(editor: Editor, patch: LabelPatch): Promise<boolean> {
  previewLabelPanel(editor, patch);
  return commitLabelPanel(editor);
}

// ------------------------------------------------------------------------------ in-place editing

function refreshEditDraft(editor: Editor): void {
  const e = labelUi(editor).edit;
  if (!e) return;
  setLabelDraft(editor, { ...e.base, text: e.text });
}

/** Start typing into label `id` (existing) - the edited copy shows over the hidden original. */
export function beginLabelEdit(editor: Editor, id: string, selectAll = true): boolean {
  const l = editor.vectorItem('labels', id);
  if (!l) return false;
  const blocked = labelBlocker(editor, l);
  if (blocked) {
    editor.notify(blocked, 'warning');
    return false;
  }
  endLabelEdit(editor, true);
  const s = labelUi(editor);
  s.selected = id;
  s.preview = null;
  s.edit = { id, isNew: false, base: l, text: l.text, selStart: selectAll ? 0 : l.text.length, selEnd: l.text.length };
  setHiddenVectors(editor, [id]);
  refreshEditDraft(editor);
  s.focusRequest++;
  bump(editor);
  return true;
}

/** Place a new label at (x, y) and start typing into it (nothing is written until commit). */
export async function beginNewLabel(editor: Editor, x: number, y: number, text = ''): Promise<boolean> {
  endLabelEdit(editor, true);
  const layer = await ensureVectorLayer(editor, 'labels');
  const blocked = editor.vectorEditBlocker('labels', layer);
  if (blocked) {
    editor.notify(blocked, 'warning');
    return false;
  }
  const base = buildLabel(editor, layer, { text: 'x', x, y });
  if (!base) return false;
  const s = labelUi(editor);
  s.selected = null;
  s.preview = null;
  s.edit = { id: base.id, isNew: true, base: { ...base, text: '' }, text, selStart: text.length, selEnd: text.length };
  setHiddenVectors(editor, null);
  refreshEditDraft(editor);
  s.focusRequest++;
  bump(editor);
  return true;
}

/** The typed text and selection changed (the hidden textarea). Draft only; quiet (no React). */
export function setLabelEditText(editor: Editor, text: string, selStart: number, selEnd: number): void {
  const e = labelUi(editor).edit;
  if (!e) return;
  const changed = e.text !== text;
  e.text = text;
  e.selStart = Math.max(0, Math.min(text.length, selStart));
  e.selEnd = Math.max(0, Math.min(text.length, selEnd));
  if (changed) refreshEditDraft(editor);
  labelUi(editor).version++;
}

/** The label as it would be committed right now (null when the text is empty). */
export function editedLabel(editor: Editor): LabelItem | null {
  const e = labelUi(editor).edit;
  if (!e || !e.text.trim()) return null;
  return normalizeLabel({ ...e.base, text: e.text });
}

/** Finish the session: `commit` writes ONE `editVector` (add / change / delete when emptied);
 * otherwise it's dropped. Resolves when written. */
export async function endLabelEdit(editor: Editor, commit: boolean): Promise<LabelItem | null> {
  const s = labelUi(editor);
  const e = s.edit;
  if (!e) return null;
  s.edit = null;
  setLabelDraft(editor, null);
  setHiddenVectors(editor, null);
  bump(editor);
  if (!commit) return null;
  const next = e.text.trim() ? normalizeLabel({ ...e.base, text: e.text }) : null;
  if (e.isNew) {
    if (!next) return null;
    const ok = await editor.editVector('labels', 'Add label', { put: [next], remove: [] });
    if (ok) selectLabel(editor, next.id);
    return ok ? next : null;
  }
  if (!next) {
    await deleteLabels(editor, [e.id]);
    return null;
  }
  // R9 (Plan 12 S5): a label naming a feature renames the feature too (and its other labels) -
  // in the same undo step as the text.
  const own = !!next.featureId && !editor.history.grouping;
  if (own) editor.history.beginGroup({ label: 'Edit label text' });
  let ok = false;
  try {
    ok = await putLabel(editor, next, 'Edit label text');
    if (ok && next.featureId) await syncFeatureFromLabel(editor, next);
  } finally {
    if (own) await editor.history.endGroup();
  }
  return ok ? next : (editor.vectorItem('labels', e.id) ?? null);
}

/** Replace the whole edited text (the name generator) and select it. */
export function replaceEditText(editor: Editor, text: string): void {
  const e = labelUi(editor).edit;
  if (!e) return;
  setLabelEditText(editor, text, 0, text.length);
  labelUi(editor).focusRequest++;
  bump(editor);
}

/** Request the in-place editor to (re)take focus. */
export function requestLabelFocus(editor: Editor): void {
  labelUi(editor).focusRequest++;
  bump(editor, false);
}
