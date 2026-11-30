/** What the path tool (P) and edit points (Shift+P) do to paths (Phase 5, Plan/03 §7). The tools'
 * pointer handlers and keys, the options panel, the right-click menu and the `path.*` automation
 * commands all call these, so each is the same action with the same undo label.
 *
 * Every content change is ONE undo step: `Editor.editVector` for instant actions, a vector stroke
 * for live drags and slider previews (applied as they go, sealed once). The selection
 * (vector/pathSelection.ts) and the tool options are UI state. No React, no Pixi. */
import type { Editor } from '../Editor';
import { allLayers, findLayer } from '../document/createDocument';
import { PATH_STYLES, PATH_STYLE_INFO, defaultPathStyle, newVectorId, normalizePath, type PathItem, type PathStyle } from '../document/vector';
import { deletePoint, hitControlPoint, insertPoint, insertPointAt, joinPaths, movePoint, nearestEnd, reversePath, splitPath, type PathEnd } from './pathEdit';
import { pathSelection, selectPath, selectedPath } from './pathSelection';
import { pointCount } from './spline';
import { ensureVectorLayer } from './vectorLayers';

export const PATH_TOOL_ID = 'path';
export const PATH_EDIT_TOOL_ID = 'pathEdit';

/** Screen px: a control-point handle's hit radius (the overlay draws it the same size). */
export const PATH_HANDLE_PX = 7;
/** Screen px: how close to the curve a click must be to hit the path / insert a point. */
export const PATH_CURVE_PX = 6;
/** Screen px: an end point snaps to another path's end within this (U11; Alt switches it off). */
export const PATH_SNAP_PX = 10;

// ------------------------------------------------------------------------------ the look (options)

/** What a new path looks like: the tool options resolved for this map's mode. */
export interface PathLook {
  style: PathStyle;
  /** '#rrggbb' */
  colour: string;
  width: number;
  roughness: number;
  overObjects: boolean;
  sharp: boolean;
}

const hex = (n: number) => `#${(n & 0xffffff).toString(16).padStart(6, '0')}`;
const parseHex = (s: string): number | null => (/^#[0-9a-fA-F]{6}$/.test(s) ? parseInt(s.slice(1), 16) : null);

/** Style, colour and width are remembered PER MAP MODE (an atlas road and a battlemap road are
 * different things): option keys `styleA`/`styleB` etc., -1 = the mode's default
 * (`defaultPathStyle`). Roughness, over-objects and sharp corners are shared. */
const modeSuffix = (editor: Editor) => (editor.doc.mode === 'atlas' ? 'A' : 'B');

export function pathModeDefaults(editor: Editor): { style: PathStyle; width: number; colour: string } {
  const grid = editor.doc.canvas.grid;
  const d = defaultPathStyle(editor.doc.mode === 'atlas' ? 'atlas' : 'battlemap', grid.pxPerSquare > 0 ? grid.pxPerSquare : 140);
  // Phase 9: a theme's path colour (WD `path_color`, theme/themeExtras.ts) is the atlas default.
  const themed = editor.doc.mode === 'atlas' ? editor.doc.themeExtras?.pathColour : undefined;
  return themed ? { ...d, colour: themed } : d;
}

export function pathToolLook(editor: Editor): PathLook {
  const o = editor.toolOptions(PATH_TOOL_ID);
  const sfx = modeSuffix(editor);
  const d = pathModeDefaults(editor);
  const si = o[`style${sfx}`] ?? -1;
  const ci = o[`colour${sfx}`] ?? -1;
  const wi = o[`width${sfx}`] ?? -1;
  return {
    style: si >= 0 && si < PATH_STYLES.length ? PATH_STYLES[Math.round(si)] : d.style,
    colour: ci >= 0 ? hex(ci) : d.colour,
    width: wi > 0 ? wi : d.width,
    roughness: Math.min(1, Math.max(0, o.roughness ?? 0)),
    overObjects: (o.overObjects ?? 0) >= 0.5,
    sharp: (o.sharp ?? 0) >= 0.5,
  };
}

/** Style options in the order the picker lists them: Wonderdraft's on atlas maps first, the
 * textured ones first on battlemaps. Every style is offered in both modes. */
export function pathStyleOrder(editor: Editor): PathStyle[] {
  const textured = PATH_STYLES.filter((s) => ['road', 'cobble', 'stream', 'cliff', 'wall'].includes(s));
  const wd = PATH_STYLES.filter((s) => !textured.includes(s));
  return editor.doc.mode === 'atlas' ? [...wd, ...textured] : [...textured, ...wd];
}

function lookToOptions(editor: Editor, patch: Partial<PathLook>): Record<string, number> {
  const sfx = modeSuffix(editor);
  const out: Record<string, number> = {};
  if (patch.style !== undefined) out[`style${sfx}`] = PATH_STYLES.indexOf(patch.style);
  if (patch.colour !== undefined) {
    const n = parseHex(patch.colour);
    if (n !== null) out[`colour${sfx}`] = n;
  }
  if (patch.width !== undefined && patch.width > 0) out[`width${sfx}`] = patch.width;
  if (patch.roughness !== undefined) out.roughness = Math.min(1, Math.max(0, patch.roughness));
  if (patch.overObjects !== undefined) out.overObjects = patch.overObjects ? 1 : 0;
  if (patch.sharp !== undefined) out.sharp = patch.sharp ? 1 : 0;
  return out;
}

/** A path with `patch` applied, optional fields omitted when default. */
export function withLook(p: PathItem, patch: Partial<PathLook> & { opacity?: number; seed?: number; closed?: boolean; z?: number }): PathItem {
  const raw: Record<string, unknown> = { ...p, ...patch };
  return normalizePath(raw) ?? p;
}

const LOOK_LABEL: Record<keyof PathLook, string> = {
  style: 'Path style',
  colour: 'Path colour',
  width: 'Path width',
  roughness: 'Path roughness',
  overObjects: 'Draw path over objects',
  sharp: 'Sharp path corners',
};

function lookLabel(patch: Partial<PathLook>): string {
  const keys = Object.keys(patch) as Array<keyof PathLook>;
  if (keys.length !== 1) return 'Path style';
  if (keys[0] === 'overObjects') return patch.overObjects ? 'Draw path over objects' : 'Draw path under objects';
  return LOOK_LABEL[keys[0]];
}

/** Change the tool options (remembered) and, when a path is selected, that path too (one undo
 * step). Resolves whether the selected path changed. */
export function setPathLook(editor: Editor, patch: Partial<PathLook>): Promise<boolean> {
  // Cobble, stream, cliff and wall carry their own colours (the tint multiplies them), so picking
  // one switches a dark tint to white; going back to a line style from white restores the ink.
  if (patch.style && !patch.colour) {
    const cur = selectedPath(editor)?.colour ?? pathToolLook(editor).colour;
    const selfColoured = PATH_STYLE_INFO[patch.style].textured && patch.style !== 'road';
    if (selfColoured && cur.toLowerCase() !== '#ffffff') patch = { ...patch, colour: '#ffffff' };
    else if (!PATH_STYLE_INFO[patch.style].textured && cur.toLowerCase() === '#ffffff') patch = { ...patch, colour: defaultPathStyle(editor.doc.mode, editor.doc.canvas.grid.pxPerSquare).colour };
    else if (patch.style === 'road' && cur.toLowerCase() === '#ffffff') patch = { ...patch, colour: defaultPathStyle('battlemap').colour };
  }
  editor.setToolOptions(PATH_TOOL_ID, lookToOptions(editor, patch));
  const p = selectedPath(editor);
  if (!p) return Promise.resolve(false);
  return updatePath(editor, p.id, patch, lookLabel(patch));
}

/** Slider drags (width, roughness): every change applies live to the selected path, the release
 * (`commitPathLook`) seals ONE undo step. */
const previews = new WeakMap<Editor, string>();

export function previewPathLook(editor: Editor, patch: Partial<PathLook>): void {
  editor.setToolOptions(PATH_TOOL_ID, lookToOptions(editor, patch));
  const p = selectedPath(editor);
  if (!p) return;
  if (previews.get(editor) !== p.id || !editor.vectorStroking) {
    if (!editor.beginVectorStroke('paths', p.layer, lookLabel(patch))) return;
    previews.set(editor, p.id);
  }
  editor.vectorStrokeAdd({ put: [withLook(p, patch)], remove: [] });
}

export function commitPathLook(editor: Editor): Promise<void> {
  if (!previews.has(editor)) return Promise.resolve();
  previews.delete(editor);
  return editor.endVectorStroke();
}

// ------------------------------------------------------------------------------ queries

/** Visible `paths` layers - what clicks and snapping look at. */
export function visiblePathLayers(editor: Editor): Set<string> {
  return new Set(allLayers(editor.doc).filter((l) => l.kind === 'paths' && l.visible).map((l) => l.id));
}

/** The topmost path under (x, y) within `tol` world px, or null. */
export function hitPath(editor: Editor, x: number, y: number, tol: number): PathItem | null {
  const hit = editor.vectorIndex.hitTest(x, y, tol, { coll: 'paths', layers: visiblePathLayers(editor) })[0];
  return hit ? (hit.item as PathItem) : null;
}

export interface SnapEnd {
  id: string;
  end: PathEnd;
  x: number;
  y: number;
}

/** The open-path end point nearest (x, y) within `tol` world px (excluding `exclude`), or null.
 * U11: the tools skip this while Alt is held. */
export function findSnapEnd(editor: Editor, x: number, y: number, tol: number, exclude?: string): SnapEnd | null {
  const layers = visiblePathLayers(editor);
  let best: SnapEnd | null = null;
  let bestD = tol;
  for (const e of editor.vectorIndex.search({ minX: x - tol, minY: y - tol, maxX: x + tol, maxY: y + tol }, 'paths')) {
    const p = e.item as PathItem;
    if (p.id === exclude || p.closed || !layers.has(p.layer)) continue;
    const n = p.points.length;
    for (const [end, px, py] of [
      ['start', p.points[0], p.points[1]],
      ['end', p.points[n - 2], p.points[n - 1]],
    ] as Array<[PathEnd, number, number]>) {
      const d = Math.hypot(px - x, py - y);
      if (d <= bestD) {
        bestD = d;
        best = { id: p.id, end, x: px, y: py };
      }
    }
  }
  return best;
}

/** World px for `px` screen px at the current zoom. */
export const screenToWorldPx = (editor: Editor, px: number) => px / (editor.camera.zoom || 1);

// ------------------------------------------------------------------------------ create / update

export interface NewPathInput extends Partial<PathLook> {
  points: number[];
  closed?: boolean;
  /** A `paths` layer; default the active / first one, else a new "Paths" layer. */
  layer?: string;
  seed?: number;
  opacity?: number;
}

/** A deterministic seed from the first point (so the same clicks give the same wobble). */
export function pathSeedFor(points: readonly number[]): number {
  const x = Math.round(points[0] ?? 0) | 0;
  const y = Math.round(points[1] ?? 0) | 0;
  return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) >>> 0;
}

/** Build a path item from the tool look + overrides (no write). Null when the points are invalid. */
export function buildPath(editor: Editor, layer: string, input: NewPathInput): PathItem | null {
  const look = { ...pathToolLook(editor), ...stripUndefined(input) };
  const raw = {
    id: newVectorId('paths'),
    layer,
    points: input.points,
    closed: input.closed,
    style: look.style,
    colour: look.colour,
    width: look.width,
    roughness: look.roughness,
    seed: input.seed ?? pathSeedFor(input.points),
    opacity: input.opacity,
    overObjects: look.overObjects,
    sharp: look.sharp,
  };
  return normalizePath(raw);
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

/** Add one path (one undo step "Draw path"; a "Paths" layer first when the map has none). */
export async function addPath(editor: Editor, input: NewPathInput, label = 'Draw path'): Promise<PathItem | null> {
  const layer = input.layer ?? (await ensureVectorLayer(editor, 'paths'));
  const item = buildPath(editor, layer, input);
  if (!item) {
    editor.notify('A path needs at least two points.', 'warning');
    return null;
  }
  const ok = await editor.editVector('paths', label, { put: [item], remove: [] });
  return ok ? item : null;
}

const sameLook = (a: PathItem, b: PathItem) => a.style === b.style && a.colour === b.colour && a.width === b.width && a.layer === b.layer;

/** Finish a drawn path: add it, or - when an end was snapped onto another path's end and the two
 * look the same - extend that path instead (the join welds the snapped ends). Closed paths never
 * join. ONE undo step "Draw path". Resolves the path that now holds the new points. */
export async function commitDrawnPath(editor: Editor, input: NewPathInput, snaps: { start?: SnapEnd | null; end?: SnapEnd | null } = {}): Promise<PathItem | null> {
  const layer = input.layer ?? (await ensureVectorLayer(editor, 'paths'));
  let item = buildPath(editor, layer, input);
  if (!item) {
    editor.notify('A path needs at least two points.', 'warning');
    return null;
  }
  const remove: string[] = [];
  if (!item.closed) {
    const s = snaps.start ? editor.vectorItem('paths', snaps.start.id) : undefined;
    if (s && snaps.start && sameLook(s, item)) {
      const j = joinPaths(s, snaps.start.end, item, 'start', 0.5);
      if (j) item = j;
    }
    const e = snaps.end ? editor.vectorItem('paths', snaps.end.id) : undefined;
    if (e && snaps.end && e.id !== item.id && sameLook(e, item)) {
      const j = joinPaths(item, 'end', e, snaps.end.end, 0.5);
      if (j) {
        item = j;
        remove.push(e.id);
      }
    }
  }
  const ok = await editor.editVector('paths', 'Draw path', { put: [item], remove });
  return ok ? item : null;
}

/** Replace fields of a path (look, points, closed, layer...). One undo step. */
export function updatePath(editor: Editor, id: string, patch: Partial<PathItem> | Partial<PathLook>, label = 'Edit path'): Promise<boolean> {
  const p = editor.vectorItem('paths', id);
  if (!p) return Promise.resolve(false);
  const next = withLook(p, patch as Partial<PathLook>);
  return editor.editVector('paths', label, { put: [next], remove: [] });
}

export function removePaths(editor: Editor, ids: string[], label?: string): Promise<boolean> {
  const present = ids.filter((id) => editor.vectorItem('paths', id));
  if (!present.length) return Promise.resolve(false);
  return editor.editVector('paths', label ?? (present.length === 1 ? 'Delete path' : `Delete ${present.length} paths`), { put: [], remove: present });
}

// ------------------------------------------------------------------------------ point edits

/** Insert a point on the curve nearest (x, y) (or after control index `after` at exactly (x, y)).
 * One undo step "Insert point"; selects the new point. Resolves its index, or -1. */
export async function insertPathPoint(editor: Editor, id: string, x: number, y: number, after?: number): Promise<number> {
  const p = editor.vectorItem('paths', id);
  if (!p) return -1;
  let next: PathItem;
  let index: number;
  if (after !== undefined) {
    const n = pointCount(p.points);
    const a = Math.max(0, Math.min(n - 1, Math.floor(after)));
    next = insertPoint(p, a, x, y);
    index = a + 1;
  } else {
    const r = insertPointAt(p, x, y);
    if (!r) return -1;
    next = r.path;
    index = r.index;
  }
  if (!(await editor.editVector('paths', 'Insert point', { put: [next], remove: [] }))) return -1;
  if (pathSelection(editor).id === id) selectPath(editor, id, index);
  return index;
}

/** Delete control point `index`; the whole path when it would be too short. One undo step. */
export async function deletePathPoint(editor: Editor, id: string, index: number): Promise<'point' | 'path' | null> {
  const p = editor.vectorItem('paths', id);
  if (!p || index < 0 || index >= pointCount(p.points)) return null;
  const next = deletePoint(p, index);
  if (!next) return (await removePaths(editor, [id])) ? 'path' : null;
  if (!(await editor.editVector('paths', 'Delete point', { put: [next], remove: [] }))) return null;
  const sel = pathSelection(editor);
  if (sel.id === id) selectPath(editor, id, Math.min(index, pointCount(next.points) - 1));
  return 'point';
}

export function movePathPoint(editor: Editor, id: string, index: number, x: number, y: number, label = 'Move point'): Promise<boolean> {
  const p = editor.vectorItem('paths', id);
  if (!p || index < 0 || index >= pointCount(p.points)) return Promise.resolve(false);
  return editor.editVector('paths', label, { put: [movePoint(p, index, x, y)], remove: [] });
}

/** Arrow keys on the selected point (Shift = 10 px). */
export function nudgeSelectedPoint(editor: Editor, dx: number, dy: number): Promise<boolean> {
  const sel = pathSelection(editor);
  const p = selectedPath(editor);
  if (!p || sel.point < 0) return Promise.resolve(false);
  return movePathPoint(editor, p.id, sel.point, p.points[2 * sel.point] + dx, p.points[2 * sel.point + 1] + dy, 'Nudge point');
}

// ------------------------------------------------------------------------------ split / join / reverse

/** Split at control point `index` (a closed path opens there). One undo step "Split path".
 * Resolves the resulting paths (the first keeps the id), or null (notice shown). */
export async function splitPathAt(editor: Editor, id: string, index: number): Promise<PathItem[] | null> {
  const p = editor.vectorItem('paths', id);
  if (!p) return null;
  const parts = splitPath(p, index);
  if (!parts) {
    editor.notify("A path can't be split at its end point.", 'info');
    return null;
  }
  if (!(await editor.editVector('paths', 'Split path', { put: parts, remove: [] }))) return null;
  if (pathSelection(editor).id === id) selectPath(editor, id, -1);
  return parts;
}

/** Split where the user pointed: at the control point within `tol` world px, else at a new point
 * on the curve there (insert + split = ONE undo step). */
export async function splitPathHere(editor: Editor, id: string, x: number, y: number, tol: number): Promise<PathItem[] | null> {
  const p = editor.vectorItem('paths', id);
  if (!p) return null;
  const k = hitControlPoint(p.points, x, y, tol);
  if (k >= 0) return splitPathAt(editor, id, k);
  const ins = insertPointAt(p, x, y);
  const parts = ins ? splitPath(ins.path, ins.index) : null;
  if (!parts) {
    editor.notify("A path can't be split at its end point.", 'info');
    return null;
  }
  if (!(await editor.editVector('paths', 'Split path', { put: parts, remove: [] }))) return null;
  if (pathSelection(editor).id === id) selectPath(editor, id, -1);
  return parts;
}

/** The nearest pair of open ends between `a` and any other path on a visible paths layer (or
 * `b` only). */
export function nearestJoin(editor: Editor, a: PathItem, opts: { b?: PathItem; endA?: PathEnd } = {}): { b: PathItem; endA: PathEnd; endB: PathEnd; dist: number } | null {
  if (a.closed) return null;
  const layers = visiblePathLayers(editor);
  const cands = opts.b ? [opts.b] : (editor.doc.paths as readonly PathItem[]).filter((p) => p.id !== a.id && !p.closed && layers.has(p.layer));
  const n = a.points.length;
  const endsA: Array<[PathEnd, number, number]> = [
    ['start', a.points[0], a.points[1]],
    ['end', a.points[n - 2], a.points[n - 1]],
  ];
  let best: { b: PathItem; endA: PathEnd; endB: PathEnd; dist: number } | null = null;
  for (const b of cands) {
    if (b.closed || b.id === a.id) continue;
    for (const [ea, x, y] of endsA) {
      if (opts.endA && ea !== opts.endA) continue;
      const ne = nearestEnd(b, x, y);
      if (!best || ne.dist < best.dist) best = { b, endA: ea, endB: ne.end, dist: ne.dist };
    }
  }
  return best;
}

/** Join path `a` with `b` (default: the path whose end is nearest one of `a`'s ends) end to end.
 * Ends within `weld` px become one point; farther ones are bridged. The result keeps `a`'s id
 * and look; `b` goes. One undo step "Join paths". */
export async function joinPathsAction(editor: Editor, aId: string, opts: { bId?: string; endA?: PathEnd; endB?: PathEnd; weld?: number } = {}): Promise<PathItem | null> {
  const a = editor.vectorItem('paths', aId);
  if (!a) return null;
  const bGiven = opts.bId ? editor.vectorItem('paths', opts.bId) : undefined;
  if (opts.bId && !bGiven) return null;
  if (a.closed || bGiven?.closed) {
    editor.notify("A closed path can't be joined - split it first.", 'info');
    return null;
  }
  const near = nearestJoin(editor, a, { b: bGiven, endA: opts.endA });
  if (!near) {
    editor.notify('There is no other open path to join.', 'info');
    return null;
  }
  const endA = opts.endA ?? near.endA;
  const endB = opts.endB ?? near.endB;
  const weld = opts.weld ?? Math.max(2, a.width * 0.25);
  const joined = joinPaths(a, endA, near.b, endB, weld);
  if (!joined) return null;
  if (!(await editor.editVector('paths', 'Join paths', { put: [joined], remove: [near.b.id] }))) return null;
  if (pathSelection(editor).id === near.b.id || pathSelection(editor).id === aId) selectPath(editor, aId, -1);
  return joined;
}

export async function reversePathAction(editor: Editor, id: string): Promise<boolean> {
  const p = editor.vectorItem('paths', id);
  if (!p) return false;
  const ok = await editor.editVector('paths', 'Reverse path', { put: [reversePath(p)], remove: [] });
  const sel = pathSelection(editor);
  if (ok && sel.id === id && sel.point >= 0) selectPath(editor, id, pointCount(p.points) - 1 - sel.point);
  return ok;
}

export function setPathOverObjects(editor: Editor, id: string, over: boolean): Promise<boolean> {
  return updatePath(editor, id, { overObjects: over }, over ? 'Draw path over objects' : 'Draw path under objects');
}

/** Close an open path into a loop / open a loop (one undo step). */
export function setPathClosed(editor: Editor, id: string, closed: boolean): Promise<boolean> {
  const p = editor.vectorItem('paths', id);
  if (!p || (closed && pointCount(p.points) < 3)) return Promise.resolve(false);
  return updatePath(editor, id, { closed }, closed ? 'Close path' : 'Open path');
}

/** Why the selected path can't be edited (its layer is locked / hidden), or null. */
export function pathBlocker(editor: Editor, p: PathItem): string | null {
  return findLayer(editor.doc, p.layer) ? editor.vectorEditBlocker('paths', p.layer) : 'Its layer is gone.';
}
