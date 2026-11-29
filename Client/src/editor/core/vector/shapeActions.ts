/** Shape actions (Phase 5, Plan/03 §7, Inkarnate's shape tool): polygon / rectangle / ellipse
 * filled with a material or a flat colour, with an optional border strip. ONE module shared by
 * the shape tool (U), its options panel, the right-click menu and the automation commands, so a
 * key, a click and an AI edit are the same code.
 *
 *   - UI state (`shapeUi`): the selected shape and the polygon being drawn. Never journaled; one
 *     per editor (WeakMap, like objects/objectSelection.ts). It follows the editor's vector
 *     deltas, so an undone or deleted shape drops out of the selection.
 *   - Tool options are numbers (tools/types.ts), so the style is encoded: `material` = index into
 *     MATERIALS (-1 = flat colour), colours 0xRRGGBB, `borderStyle` = index into PATH_STYLES.
 *   - Every edit is `Editor.editVector('shapes', ...)` - one undo step with a readable name.
 *   - Snapping (U11): to the battlemap's square grid lines and to other shapes' corners, within
 *     ~10 screen px. Callers decide when Alt turns it off (see shapeTool.ts).
 *
 * Pure apart from the Editor it is handed. `shapeActions.test.ts`. */
import { allLayers, findLayer } from '../document/createDocument';
import type { MapMode } from '../document/types';
import { PATH_STYLES, compareZ, newVectorId, normalizeShape, type PathStyle, type ShapeBorder, type ShapeFill, type ShapeItem, type ShapeKind } from '../document/vector';
import type { Editor } from '../Editor';
import { MATERIALS, getMaterial } from '../paint/materials';
import type { ToolOptionValues } from '../tools/types';
import { setHiddenVectors, setShapeDraft, vectorDrafts } from './drafts';
import { shapeGeometry } from './geometry';
import { translatePoints } from './polygon';
import { ensureVectorLayer } from './vectorLayers';
import { snapToGrid } from '../overlay/grid';

export const SHAPE_TOOL_ID = 'shape';
export const SHAPE_MODES: readonly ShapeKind[] = ['polygon', 'rect', 'ellipse'];
export const SHAPE_MODE_LABEL: Record<ShapeKind, string> = { polygon: 'Polygon', rect: 'Rectangle', ellipse: 'Ellipse' };

/** Screen px within which a point snaps / a handle is grabbed. */
export const SNAP_SCREEN_PX = 10;
export const HANDLE_SCREEN_PX = 8;

// ------------------------------------------------------------------------------ UI state

export interface ShapeUiState {
  /** The selected shape (handles shown while the shape tool is active). */
  selected: string | null;
  /** The polygon being drawn: placed points, image px. */
  drawing: number[] | null;
  /** Where the pointer is (the rubber band's free end), image px. */
  cursor: { x: number; y: number } | null;
  /** Bumped on every change the overlay redraws for. */
  version: number;
}

const uiStates = new WeakMap<Editor, ShapeUiState>();

export function shapeUi(editor: Editor): ShapeUiState {
  let s = uiStates.get(editor);
  if (!s) {
    const state: ShapeUiState = { selected: null, drawing: null, cursor: null, version: 0 };
    s = state;
    uiStates.set(editor, s);
    editor.onVector((coll, delta) => {
      if (!state.selected) return;
      if (coll === null || delta === null || coll === 'shapes') {
        if (!editor.vectorItem('shapes', state.selected)) state.selected = null;
        state.version++;
      }
    });
  }
  return s;
}

export function selectedShape(editor: Editor): ShapeItem | undefined {
  const id = shapeUi(editor).selected;
  return id ? editor.vectorItem('shapes', id) : undefined;
}

/** Select one shape (or none). Notifies React once. */
export function selectShape(editor: Editor, id: string | null): void {
  const s = shapeUi(editor);
  if (s.selected === id) return;
  s.selected = id;
  s.version++;
  editor.emit();
}

// ------------------------------------------------------------------------------ style <-> options

export interface ShapeStyle {
  fill: ShapeFill;
  border: ShapeBorder | null;
}

export const SHAPE_DEFAULTS = {
  mode: 1,
  material: MATERIALS.findIndex((m) => m.id === 'cobble'),
  colour: 0x8a7f6e,
  opacity: 1,
  materialScale: 1,
  border: 0,
  borderStyle: PATH_STYLES.indexOf('solid'),
  borderColour: 0x3b2a1a,
  borderWidth: 12,
} as const;

export const hexOf = (n: number): string => `#${(Math.max(0, Math.min(0xffffff, Math.round(n))) >>> 0).toString(16).padStart(6, '0')}`;
export const numOf = (hex: string): number => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  return m ? parseInt(m[1], 16) : 0;
};

const opt = (o: ToolOptionValues, k: keyof typeof SHAPE_DEFAULTS): number => {
  const v = o[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : SHAPE_DEFAULTS[k];
};

export function shapeModeOf(o: ToolOptionValues): ShapeKind {
  return SHAPE_MODES[Math.round(opt(o, 'mode'))] ?? 'rect';
}

export function materialOfOption(o: ToolOptionValues): string | null {
  const i = Math.round(opt(o, 'material'));
  return i >= 0 && i < MATERIALS.length ? MATERIALS[i].id : null;
}

export function borderStyleOfOption(o: ToolOptionValues): PathStyle {
  return PATH_STYLES[Math.round(opt(o, 'borderStyle'))] ?? 'solid';
}

/** The fill and border a new shape gets from the tool's options. */
export function shapeStyleFromOptions(o: ToolOptionValues): ShapeStyle {
  const fill: ShapeFill = { material: materialOfOption(o), colour: hexOf(opt(o, 'colour')), opacity: Math.min(1, Math.max(0, opt(o, 'opacity'))) };
  const scale = opt(o, 'materialScale');
  if (scale > 0 && scale !== 1) fill.scale = scale;
  const border = opt(o, 'border') >= 0.5 ? { style: borderStyleOfOption(o), colour: hexOf(opt(o, 'borderColour')), width: Math.max(0.5, opt(o, 'borderWidth')) } : null;
  return { fill, border };
}

/** The option values that describe a shape's style (picking a shape loads them, U5). */
export function optionsFromShape(s: ShapeItem): Partial<ToolOptionValues> {
  const out: Partial<ToolOptionValues> = {
    material: s.fill.material ? MATERIALS.findIndex((m) => m.id === s.fill.material) : -1,
    colour: numOf(s.fill.colour),
    opacity: s.fill.opacity,
    materialScale: s.fill.scale ?? 1,
    border: s.border ? 1 : 0,
  };
  if (s.border) {
    out.borderStyle = PATH_STYLES.indexOf(s.border.style);
    out.borderColour = numOf(s.border.colour);
    out.borderWidth = s.border.width;
  }
  return out;
}

/** Which option keys belong to the fill / the border (for the undo name of an option change). */
const FILL_KEYS = ['material', 'colour', 'opacity', 'materialScale'];
const BORDER_KEYS = ['border', 'borderStyle', 'borderColour', 'borderWidth'];

/** The shape restyled by changed tool options (null when nothing about it changes). */
export function restyleShape(s: ShapeItem, o: ToolOptionValues, changed: readonly string[]): ShapeItem | null {
  const style = shapeStyleFromOptions(o);
  let next: ShapeItem = s;
  if (changed.some((k) => FILL_KEYS.includes(k))) next = { ...next, fill: style.fill };
  if (changed.some((k) => BORDER_KEYS.includes(k))) {
    next = { ...next };
    if (style.border) next.border = style.border;
    else delete next.border;
  }
  if (next === s) return null;
  const n = normalizeShape(next);
  return n && JSON.stringify(n) !== JSON.stringify(s) ? n : null;
}

function optionLabel(changed: readonly string[]): string {
  if (changed.includes('material')) return 'Change shape material';
  if (changed.includes('colour')) return 'Change shape colour';
  if (changed.includes('opacity')) return 'Change shape opacity';
  if (changed.includes('materialScale')) return 'Change shape material scale';
  if (changed.includes('border')) return 'Toggle shape border';
  return 'Change shape border';
}

/** Set shape-tool options; with a shape selected it is restyled too (ONE undo step). */
export async function setShapeOptions(editor: Editor, values: Partial<ToolOptionValues>): Promise<boolean> {
  editor.setToolOptions(SHAPE_TOOL_ID, values);
  return commitShapeOptions(editor, Object.keys(values));
}

/** A slider / colour picker being dragged: set the options and show the selected shape restyled
 * (a draft over the hidden original) without an undo step. `commitShapeOptions` ends it. */
export function previewShapeOptions(editor: Editor, values: Partial<ToolOptionValues>): void {
  editor.setToolOptions(SHAPE_TOOL_ID, values);
  const s = selectedShape(editor);
  if (!s) return;
  const next = restyleShape(s, editor.toolOptions(SHAPE_TOOL_ID), Object.keys(values));
  setShapeDraft(editor, next);
  setHiddenVectors(editor, next ? [s.id] : null);
}

/** Apply the current options' `keys` to the selected shape: ONE undo step (none if unchanged). */
export async function commitShapeOptions(editor: Editor, keys: readonly string[]): Promise<boolean> {
  const d = vectorDrafts(editor);
  if (d.shape && d.hidden.has(d.shape.id)) {
    setShapeDraft(editor, null);
    setHiddenVectors(editor, null);
  }
  const s = selectedShape(editor);
  if (!s) return false;
  const next = restyleShape(s, editor.toolOptions(SHAPE_TOOL_ID), keys);
  if (!next) return false;
  return editor.editVector('shapes', optionLabel(keys), { put: [next], remove: [] });
}

// ------------------------------------------------------------------------------ queries

/** Shapes on one layer, bottom to top. */
export function shapesOnLayer(editor: Editor, layerId: string): ShapeItem[] {
  return editor.doc.shapes.filter((s) => s.layer === layerId).sort(compareZ);
}

function topZ(editor: Editor, layerId: string): number | undefined {
  let z: number | undefined;
  for (const s of editor.doc.shapes) if (s.layer === layerId) z = Math.max(z ?? -Infinity, s.z ?? 0);
  return z;
}

/** The topmost shape under (x, y) within `tol` px, on a visible layer. */
export function hitShape(editor: Editor, x: number, y: number, tol: number): ShapeItem | null {
  const visible = new Set(allLayers(editor.doc).filter((l) => l.kind === 'paths' && l.visible).map((l) => l.id));
  const hits = editor.vectorIndex.hitTest(x, y, tol, { coll: 'shapes', layers: visible });
  return (hits[0]?.item as ShapeItem | undefined) ?? null;
}

// ------------------------------------------------------------------------------ snapping

export interface SnapResult {
  x: number;
  y: number;
  /** What it snapped to, per axis ('corner' snaps both). */
  to: 'corner' | 'grid' | null;
}

/** The snap targets a shape offers: its outline corners (polygon points / rect corners) and, for
 * an ellipse, its centre and four extreme points. */
export function shapeSnapPoints(s: ShapeItem): number[] {
  if (s.kind === 'polygon') return s.points;
  if (s.kind === 'rect') return shapeGeometry(s).outline;
  const b = s.box!;
  const c = Math.cos(b.rot ?? 0), sn = Math.sin(b.rot ?? 0);
  const out = [b.cx, b.cy];
  for (const [ux, uy] of [[b.rx, 0], [-b.rx, 0], [0, b.ry], [0, -b.ry]]) out.push(b.cx + ux * c - uy * sn, b.cy + ux * sn + uy * c);
  return out;
}

/** Snap (x, y) to another shape's corner within `tol` (nearest wins), else each axis to the
 * nearest battlemap grid line within `tol`. `exclude` = the shape being edited. */
export function snapShapePoint(editor: Editor, x: number, y: number, tol: number, exclude?: string | null): SnapResult {
  let best: { x: number; y: number; d: number } | null = null;
  for (const e of editor.vectorIndex.search({ minX: x - tol, minY: y - tol, maxX: x + tol, maxY: y + tol }, 'shapes')) {
    if (e.item.id === exclude) continue;
    const pts = shapeSnapPoints(e.item as ShapeItem);
    for (let i = 0; i < pts.length; i += 2) {
      const d = Math.hypot(pts[i] - x, pts[i + 1] - y);
      if (d <= tol && (!best || d < best.d)) best = { x: pts[i], y: pts[i + 1], d };
    }
  }
  if (best) return { x: best.x, y: best.y, to: 'corner' };
  const g = editor.doc.canvas.grid;
  if (editor.doc.mode === 'battlemap' && g.kind === 'square' && g.pxPerSquare >= 4) {
    const gx = g.offsetX + Math.round((x - g.offsetX) / g.pxPerSquare) * g.pxPerSquare;
    const gy = g.offsetY + Math.round((y - g.offsetY) / g.pxPerSquare) * g.pxPerSquare;
    const sx = Math.abs(gx - x) <= tol;
    const sy = Math.abs(gy - y) <= tol;
    if (sx || sy) return { x: sx ? gx : x, y: sy ? gy : y, to: 'grid' };
  }
  // A shown hex grid (either mode): its corners and centres (overlay/grid.ts).
  if (g.kind === 'hex' && g.visible) {
    const p = snapToGrid(g, x, y, 'any', tol);
    if (p.snapped) return { x: p.x, y: p.y, to: 'grid' };
  }
  return { x, y, to: null };
}

/** World px for a screen-px tolerance at the current zoom. */
export function worldTol(editor: Editor, screenPx: number): number {
  return screenPx / Math.max(1e-6, editor.camera.zoom);
}

// ------------------------------------------------------------------------------ geometry edits (pure)

/** The rect / ellipse box from a drag: corner to corner, or (fromCentre) centre to corner;
 * `square` = equal half-sizes. Null when the box is under 1 px. */
export function boxFromDrag(x0: number, y0: number, x1: number, y1: number, square: boolean, fromCentre: boolean): { cx: number; cy: number; rx: number; ry: number } | null {
  let dx = x1 - x0, dy = y1 - y0;
  if (square) {
    const m = Math.max(Math.abs(dx), Math.abs(dy));
    dx = Math.sign(dx || 1) * m;
    dy = Math.sign(dy || 1) * m;
  }
  const box = fromCentre ? { cx: x0, cy: y0, rx: Math.abs(dx), ry: Math.abs(dy) } : { cx: x0 + dx / 2, cy: y0 + dy / 2, rx: Math.abs(dx) / 2, ry: Math.abs(dy) / 2 };
  return box.rx >= 0.5 && box.ry >= 0.5 ? box : null;
}

export function translateShape(s: ShapeItem, dx: number, dy: number): ShapeItem {
  if (s.kind === 'polygon') return { ...s, points: translatePoints(s.points, dx, dy) };
  return { ...s, box: { ...s.box!, cx: s.box!.cx + dx, cy: s.box!.cy + dy } };
}

/** The point a move drag snaps: a polygon's first point, a rect's first corner, an ellipse's centre. */
export function shapeAnchor(s: ShapeItem): { x: number; y: number } {
  if (s.kind === 'polygon') return { x: s.points[0], y: s.points[1] };
  if (s.kind === 'rect') {
    const o = shapeGeometry(s).outline;
    return { x: o[0], y: o[1] };
  }
  return { x: s.box!.cx, y: s.box!.cy };
}

/** Centre of the shape's outline bounds (the polygon rotation pivot). */
export function shapeCentre(s: ShapeItem): { x: number; y: number } {
  if (s.box) return { x: s.box.cx, y: s.box.cy };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < s.points.length; i += 2) {
    minX = Math.min(minX, s.points[i]);
    maxX = Math.max(maxX, s.points[i]);
    minY = Math.min(minY, s.points[i + 1]);
    maxY = Math.max(maxY, s.points[i + 1]);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
}

/** Rotate by `angle` radians clockwise about (px, py). */
export function rotateShape(s: ShapeItem, angle: number, px: number, py: number): ShapeItem {
  const c = Math.cos(angle), sn = Math.sin(angle);
  const rot = (x: number, y: number): [number, number] => [px + (x - px) * c - (y - py) * sn, py + (x - px) * sn + (y - py) * c];
  if (s.kind === 'polygon') {
    const pts = new Array<number>(s.points.length);
    for (let i = 0; i < pts.length; i += 2) [pts[i], pts[i + 1]] = rot(s.points[i], s.points[i + 1]);
    return { ...s, points: pts };
  }
  const b = s.box!;
  const [cx, cy] = rot(b.cx, b.cy);
  let r = (b.rot ?? 0) + angle;
  r = Math.atan2(Math.sin(r), Math.cos(r));
  const box: NonNullable<ShapeItem['box']> = { cx, cy, rx: b.rx, ry: b.ry };
  if (Math.abs(r) > 1e-9) box.rot = r;
  return { ...s, box };
}

/** Resize a rect / ellipse by dragging the handle at local unit position (hx, hy) (each -1, 0 or
 * 1) to world (x, y); the opposite handle stays put. `keepAspect` (Shift on a corner) scales
 * both sides equally. */
export function resizeBox(s: ShapeItem, hx: number, hy: number, x: number, y: number, keepAspect: boolean): ShapeItem {
  const b = s.box!;
  const r = b.rot ?? 0;
  const c = Math.cos(r), sn = Math.sin(r);
  // Pointer in the box's local frame.
  const lx = (x - b.cx) * c + (y - b.cy) * sn;
  const ly = -(x - b.cx) * sn + (y - b.cy) * c;
  let rx = b.rx, ry = b.ry, ox = 0, oy = 0;
  if (hx !== 0) {
    const fx = -hx * b.rx;
    rx = Math.max(0.5, Math.abs(lx - fx) / 2);
    ox = (lx + fx) / 2;
  }
  if (hy !== 0) {
    const fy = -hy * b.ry;
    ry = Math.max(0.5, Math.abs(ly - fy) / 2);
    oy = (ly + fy) / 2;
  }
  if (keepAspect && hx !== 0 && hy !== 0) {
    const k = Math.max(rx / b.rx, ry / b.ry);
    rx = b.rx * k;
    ry = b.ry * k;
    ox = -hx * b.rx + hx * rx;
    oy = -hy * b.ry + hy * ry;
  }
  const box: NonNullable<ShapeItem['box']> = { cx: b.cx + ox * c - oy * sn, cy: b.cy + ox * sn + oy * c, rx, ry };
  if (b.rot) box.rot = b.rot;
  return { ...s, box };
}

export function movePolygonPoint(s: ShapeItem, index: number, x: number, y: number): ShapeItem {
  const points = s.points.slice();
  points[2 * index] = x;
  points[2 * index + 1] = y;
  return { ...s, points };
}

/** Insert a point after vertex `after` (on the edge after -> after + 1). */
export function insertPolygonPoint(s: ShapeItem, after: number, x: number, y: number): ShapeItem {
  const points = s.points.slice();
  points.splice(2 * (after + 1), 0, x, y);
  return { ...s, points };
}

/** Remove vertex `index`; null when that would leave fewer than 3. */
export function deletePolygonPoint(s: ShapeItem, index: number): ShapeItem | null {
  if (s.points.length <= 6) return null;
  const points = s.points.slice();
  points.splice(2 * index, 2);
  return { ...s, points };
}

// ------------------------------------------------------------------------------ handles

export type ShapeHandle =
  | { kind: 'resize'; hx: number; hy: number; x: number; y: number }
  | { kind: 'rotate'; x: number; y: number }
  | { kind: 'vertex'; index: number; x: number; y: number }
  | { kind: 'insert'; after: number; x: number; y: number };

/** The handles a selected shape shows. `rotateOffset` = world px from the top edge to the
 * rotate knob (scaled by the caller so it stays a fixed screen distance). */
export function shapeHandles(s: ShapeItem, rotateOffset: number): ShapeHandle[] {
  const out: ShapeHandle[] = [];
  if (s.kind === 'polygon') {
    const n = s.points.length >> 1;
    for (let i = 0; i < n; i++) out.push({ kind: 'vertex', index: i, x: s.points[2 * i], y: s.points[2 * i + 1] });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      out.push({ kind: 'insert', after: i, x: (s.points[2 * i] + s.points[2 * j]) / 2, y: (s.points[2 * i + 1] + s.points[2 * j + 1]) / 2 });
    }
    let minY = Infinity;
    for (let i = 1; i < s.points.length; i += 2) minY = Math.min(minY, s.points[i]);
    const c = shapeCentre(s);
    out.push({ kind: 'rotate', x: c.x, y: minY - rotateOffset });
    return out;
  }
  const b = s.box!;
  const r = b.rot ?? 0;
  const c = Math.cos(r), sn = Math.sin(r);
  const at = (lx: number, ly: number) => ({ x: b.cx + lx * c - ly * sn, y: b.cy + lx * sn + ly * c });
  for (const [hx, hy] of [[-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]]) out.push({ kind: 'resize', hx, hy, ...at(hx * b.rx, hy * b.ry) });
  out.push({ kind: 'rotate', ...at(0, -b.ry - rotateOffset) });
  return out;
}

/** The handle within `tol` of (x, y), vertices before inserts before the rest; null when none. */
export function hitShapeHandle(s: ShapeItem, x: number, y: number, tol: number, rotateOffset: number): ShapeHandle | null {
  let best: ShapeHandle | null = null;
  let bestD = Infinity;
  const rank = (h: ShapeHandle) => (h.kind === 'vertex' ? 0 : h.kind === 'rotate' ? 1 : h.kind === 'resize' ? 2 : 3);
  for (const h of shapeHandles(s, rotateOffset)) {
    const d = Math.hypot(h.x - x, h.y - y);
    if (d > tol) continue;
    if (!best || rank(h) < rank(best) || (rank(h) === rank(best) && d < bestD)) {
      best = h;
      bestD = d;
    }
  }
  return best;
}

// ------------------------------------------------------------------------------ edits

export interface NewShape {
  kind: ShapeKind;
  points?: number[];
  box?: ShapeItem['box'];
  fill?: Partial<ShapeFill>;
  border?: ShapeBorder | null;
  layer?: string;
  z?: number;
}

/** Add a shape (ONE undo step, `label`; a "Paths" layer first if the map has none) on top of its
 * layer, and select it. Fill / border default to the tool's options. Null when invalid / refused. */
export async function addShape(editor: Editor, init: NewShape, label = 'Draw shape'): Promise<ShapeItem | null> {
  const style = shapeStyleFromOptions(editor.toolOptions(SHAPE_TOOL_ID));
  const layer = init.layer ?? (await ensureVectorLayer(editor, 'shapes'));
  const top = topZ(editor, layer);
  const raw: Record<string, unknown> = {
    id: newVectorId('shapes'),
    layer,
    kind: init.kind,
    points: init.points ?? [],
    box: init.box,
    fill: { ...style.fill, ...(init.fill ?? {}) },
    border: init.border === undefined ? style.border : init.border,
    z: init.z ?? (top === undefined ? 0 : Math.floor(top) + 1),
  };
  const shape = normalizeShape(raw);
  if (!shape) return null;
  if (shape.fill.material && !getMaterial(shape.fill.material)) return null;
  const ok = await editor.editVector('shapes', label, { put: [shape], remove: [] });
  if (!ok) return null;
  selectShape(editor, shape.id);
  return shape;
}

/** Replace a shape by a modified copy (ONE undo step). False when unchanged / invalid / refused. */
export async function updateShape(editor: Editor, next: ShapeItem, label: string): Promise<boolean> {
  const cur = editor.vectorItem('shapes', next.id);
  const n = normalizeShape(next);
  if (!cur || !n || JSON.stringify(n) === JSON.stringify(cur)) return false;
  return editor.editVector('shapes', label, { put: [n], remove: [] });
}

export async function deleteShapes(editor: Editor, ids: readonly string[]): Promise<boolean> {
  const have = ids.filter((id) => editor.vectorItem('shapes', id));
  if (!have.length) return false;
  return editor.editVector('shapes', have.length === 1 ? 'Delete shape' : `Delete ${have.length} shapes`, { put: [], remove: have });
}

/** A copy offset by one grid square (battlemap) or 24 px, on top; it becomes the selection. */
export async function duplicateShape(editor: Editor, id: string): Promise<ShapeItem | null> {
  const s = editor.vectorItem('shapes', id);
  if (!s) return null;
  const g = editor.doc.canvas.grid;
  const off = editor.doc.mode === 'battlemap' && g.kind === 'square' ? g.pxPerSquare : 24;
  const top = topZ(editor, s.layer) ?? 0;
  const copy: ShapeItem = { ...translateShape(s, off, off), id: newVectorId('shapes'), z: Math.floor(top) + 1 };
  const ok = await editor.editVector('shapes', 'Duplicate shape', { put: [copy], remove: [] });
  if (!ok) return null;
  selectShape(editor, copy.id);
  return copy;
}

export type ShapeOrder = 'front' | 'forward' | 'backward' | 'back';
const ORDER_LABEL: Record<ShapeOrder, string> = { front: 'Bring shape to front', forward: 'Bring shape forward', backward: 'Send shape backward', back: 'Send shape to back' };

/** Re-stack a shape among its layer's shapes; the layer's z values are renumbered 0..n-1 where
 * they change (one undo step). False when it is already there. */
export async function orderShape(editor: Editor, id: string, dir: ShapeOrder): Promise<boolean> {
  const s = editor.vectorItem('shapes', id);
  if (!s) return false;
  const list = shapesOnLayer(editor, s.layer);
  const i = list.findIndex((x) => x.id === id);
  const j = dir === 'front' ? list.length - 1 : dir === 'back' ? 0 : dir === 'forward' ? Math.min(list.length - 1, i + 1) : Math.max(0, i - 1);
  if (i === j) return false;
  const order = list.slice();
  order.splice(i, 1);
  order.splice(j, 0, s);
  const put: ShapeItem[] = [];
  order.forEach((it, k) => {
    if ((it.z ?? 0) === k) return;
    const next = { ...it };
    if (k === 0) delete next.z;
    else next.z = k;
    put.push(next);
  });
  return editor.editVector('shapes', ORDER_LABEL[dir], { put, remove: [] });
}

/** The layer a shape is on can be edited (for menus: why an action is disabled). */
export function shapeLayerBlocker(editor: Editor, s: ShapeItem): string | null {
  return editor.vectorEditBlocker('shapes', s.layer);
}

/** The shape's layer name, for the properties panel. */
export function shapeLayerName(editor: Editor, s: ShapeItem): string {
  return findLayer(editor.doc, s.layer)?.name ?? s.layer;
}

/** Default stroke width for a new border in this mode (a battlemap wall ~ 1/10 square). */
export function defaultBorderWidth(mode: MapMode, pxPerSquare: number): number {
  return mode === 'battlemap' ? Math.max(2, Math.round(pxPerSquare / 10)) : 3;
}
