/** The Unexplored brushes (Plan/10 GLB1, atlas maps only):
 *
 *   Reveal F       - erases the blackout (the party explored it): a soft round dab.
 *   Hide   Shift+F - paints it back.
 *
 * Always the map-wide Unexplored mask (document/unexplored.ts), whatever layer is active; the
 * layer is added on first use. Round dab with softness through `stampDab` (no new dab code), one
 * undo step per stroke. Every other tool keeps working under the blackout - it only hides things
 * from players, nothing under it is lost.
 *
 * Plan 12 S10 R8 "Better reveal": both tools have a "Reveal by" choice (`revealBy`, a numeric tool
 * option shared by the pair - an index into REVEAL_BY):
 *   - Brush (default): the dab brush above.
 *   - Path: click points (double-click / Enter finishes, Esc cancels, Backspace drops the last
 *     point) and the band of `pathWidth` px along them is revealed with a soft edge; with no
 *     draft, clicking ON a drawn path (Alt: don't) reveals along that path's line.
 *   - Territory: click inside a territory to reveal its whole outline (soft edge).
 *   - Cell: click (or drag across) grid cells; a hex of `size` px on a map without a grid.
 * Each is ONE undo step through core/unexplored/revealShapes.ts. The path draft is UI state
 * (`revealDraft`, per editor), drawn by render/RevealDraftRenderer.ts - never a document write.
 *
 * `registerUnexploredTools` also installs the layer guard (an undo of an older overlay-group edit
 * can't drop the layer while it hides something) and applies New Map's "Start with everything
 * unexplored" for a project that asked for it. */
import { allLayers } from '../document/createDocument';
import { ensureUnexploredLayer, findUnexploredLayer, installUnexploredGuard } from '../document/unexplored';
import type { PathItem } from '../document/vector';
import type { Editor } from '../Editor';
import { applyPendingUnexplored } from '../unexplored/unexploredActions';
import { defaultRevealWidth, revealAlongPath, revealCells, revealTerritory } from '../unexplored/revealShapes';
import { pathGeometry } from '../vector/geometry';
import { brushDabs, dabShape, strokeSamplerFor, type DabSampler } from '../globe/globeBrush';
import { brushPressure } from './pressure';
import type { PointerSample, Tool } from './types';

export const UNEXPLORED_REVEAL_TOOL_ID = 'unexploredReveal';
export const UNEXPLORED_HIDE_TOOL_ID = 'unexploredHide';
export const UNEXPLORED_TOOL_ORDER = [UNEXPLORED_REVEAL_TOOL_ID, UNEXPLORED_HIDE_TOOL_ID] as const;

export function isUnexploredTool(id: string | null | undefined): boolean {
  return id === UNEXPLORED_REVEAL_TOOL_ID || id === UNEXPLORED_HIDE_TOOL_ID;
}

/** Softness 0..1 (the options' slider) -> the dab's hardness. */
export const unexploredHardness = (softness: number) => Math.max(0, Math.min(0.95, 1 - softness));

// ------------------------------------------------------------------------------ "Reveal by"

export type RevealBy = 'brush' | 'path' | 'territory' | 'cell';
/** Index = the stored `revealBy` option value (append only). */
export const REVEAL_BY: readonly RevealBy[] = ['brush', 'path', 'territory', 'cell'];
export const REVEAL_BY_LABEL: Record<RevealBy, string> = { brush: 'Brush', path: 'Path', territory: 'Territory', cell: 'Cell' };

/** The pair's shared "Reveal by" mode. */
export function revealByOf(editor: Editor): RevealBy {
  const v = Math.round(editor.toolOptions(UNEXPLORED_REVEAL_TOOL_ID).revealBy ?? 0);
  return REVEAL_BY[v] ?? 'brush';
}

export function setRevealBy(editor: Editor, by: RevealBy): void {
  clearRevealDraft(editor);
  const v = Math.max(0, REVEAL_BY.indexOf(by));
  for (const id of UNEXPLORED_TOOL_ORDER) editor.setToolOptions(id, { revealBy: v });
}

/** Path mode's band width, image px (0 / unset = 2 % of the canvas long edge). */
export function revealPathWidth(editor: Editor): number {
  const w = editor.toolOptions(UNEXPLORED_REVEAL_TOOL_ID).pathWidth;
  return w && w > 0 ? w : defaultRevealWidth(editor.doc.canvas);
}

export function setRevealPathWidth(editor: Editor, px: number): void {
  for (const id of UNEXPLORED_TOOL_ORDER) editor.setToolOptions(id, { pathWidth: Math.max(1, px) });
}

/** Generic option rows (EditorToolOptions) that mean nothing in the current mode: the brush size
 * in Path / Territory, the softness in Cell. */
export function unexploredFieldHidden(editor: Editor, field: string): boolean {
  const by = revealByOf(editor);
  if (field === 'size') return by === 'path' || by === 'territory';
  if (field === 'softness') return by === 'cell';
  return false;
}

// ------------------------------------------------------------------------------ path draft (UI state)

export interface RevealDraft {
  /** Committed points, flat image px. */
  points: number[];
  /** The rubber band's end, or null. */
  hover: { x: number; y: number } | null;
  /** Bumped on every change (the renderer compares it once per frame). */
  version: number;
}

const drafts = new WeakMap<object, RevealDraft>();

export function revealDraft(editor: object): RevealDraft {
  let d = drafts.get(editor);
  if (!d) drafts.set(editor, (d = { points: [], hover: null, version: 0 }));
  return d;
}

function setDraftPoints(editor: Editor, points: number[]): void {
  const d = revealDraft(editor);
  d.points = points;
  d.version++;
  editor.emit(); // the panel's "Finish" / point count: per click, never per pointer move
}

export function clearRevealDraft(editor: Editor): void {
  const d = revealDraft(editor);
  if (!d.points.length && !d.hover) return;
  d.points = [];
  d.hover = null;
  d.version++;
  editor.emit();
}

/** Finish the path draft: reveal (or hide, with the Hide tool) along it. Resolves true when the
 * mask changed. */
export function finishRevealPath(editor: Editor): Promise<boolean> {
  const pts = revealDraft(editor).points;
  clearRevealDraft(editor);
  if (pts.length < 2) return Promise.resolve(false);
  const hide = editor.activeToolId === UNEXPLORED_HIDE_TOOL_ID;
  const softness = editor.toolOptions(editor.activeToolId).softness ?? 0.5;
  return revealAlongPath(editor, pts, { widthPx: revealPathWidth(editor), softness, hide });
}

/** Reveal needs something hidden: say so (and do nothing) when the map has no blackout. */
function nothingHidden(editor: Editor): boolean {
  const layer = findUnexploredLayer(editor.doc);
  const store = layer ? editor.raster.get(layer.id) : undefined;
  if (layer && store && store.tileCount > 0) return false;
  editor.notify('Nothing on this map is unexplored yet - hide some of it first (Shift+F, or Map › Hide everything).', 'info');
  return true;
}

/** AU "nothing silent": a reveal that changed nothing (it was all explored already) says so. Only
 * when the edit was allowed - a refused one (locked layer, no blackout) has said why already. */
function sayIfUnchanged(editor: Editor, done: Promise<boolean>, reveal: boolean): void {
  void done.then((changed) => {
    if (changed) return;
    const layer = findUnexploredLayer(editor.doc);
    const store = layer ? editor.raster.get(layer.id) : undefined;
    if (!layer || !store || store.tileCount === 0 || editor.rasterEditBlocker(layer.id)) return;
    editor.notify(reveal ? 'Nothing there was hidden - players can already see it.' : 'All of that is already hidden.', 'info');
  });
}

const DOUBLE_CLICK_MS = 350;
const CLICK_PX = 5;

function unexploredBrush(id: string, reveal: boolean): Tool {
  let sampler: DabSampler | null = null;
  let cellPts: Array<{ x: number; y: number }> | null = null;
  let lastClick: { time: number; sx: number; sy: number } | null = null;
  const softnessOf = (editor: Editor) => editor.toolOptions(id).softness ?? 0.5;
  const dab = (editor: Editor, x: number, y: number, s: PointerSample) => {
    const o = editor.toolOptions(id);
    // Plan/10 §4.6: on the globe, the latitude ellipse plus a copy across the seam.
    for (const g of brushDabs(editor, x, y, o.size / 2, 0)) {
      editor.strokeDab({ x: g.x, y: g.y, radius: o.size / 2, hardness: unexploredHardness(o.softness ?? 0.5), mode: reveal ? 'erase' : 'add', strength: Math.min(1, 0.35 + 0.65 * brushPressure(s)), ...dabShape(g) });
    }
  };
  const end = (editor: Editor) => {
    if (!sampler) return;
    sampler = null;
    void editor.endStroke();
  };

  const pathDown = (editor: Editor, s: PointerSample) => {
    const d = revealDraft(editor);
    if (lastClick && s.time - lastClick.time < DOUBLE_CLICK_MS && Math.hypot(s.sx - lastClick.sx, s.sy - lastClick.sy) < CLICK_PX && d.points.length >= 4) {
      lastClick = null;
      sayIfUnchanged(editor, finishRevealPath(editor), reveal);
      return;
    }
    lastClick = { time: s.time, sx: s.sx, sy: s.sy };
    if (!d.points.length) {
      if (reveal && nothingHidden(editor)) return;
      if (!s.alt) {
        // No draft yet: a click ON a drawn path reveals along its line.
        const shown = new Set(allLayers(editor.doc).filter((l) => l.kind === 'paths' && l.visible).map((l) => l.id));
        const tol = 6 / Math.max(1e-6, editor.camera.zoom);
        const hit = editor.vectorIndex.hitTest(s.x, s.y, tol, { coll: 'paths', layers: shown })[0];
        if (hit) {
          const p = hit.item as PathItem;
          const line = pathGeometry(p).line;
          const pts = p.closed && line.length >= 2 ? [...line, line[0], line[1]] : line;
          lastClick = null;
          sayIfUnchanged(editor, revealAlongPath(editor, pts, { widthPx: revealPathWidth(editor), softness: softnessOf(editor), hide: !reveal }), reveal);
          return;
        }
      }
    }
    setDraftPoints(editor, [...d.points, s.x, s.y]);
  };

  return {
    id,
    label: reveal ? 'Reveal (unexplored)' : 'Hide (unexplored)',
    hotkey: reveal ? 'F' : 'Shift+F',
    group: 'atlas',
    modes: ['atlas'],
    hint: reveal ? 'Reveal the map to players: erase the unexplored blackout (by brush, path, territory or grid cell)' : 'Hide part of the map from players: paint the unexplored blackout',
    cursor: 'brush',
    layerKinds: ['unexplored'],
    globe: true,
    options: {
      size: { min: 8, max: 4096, step: 8, default: 192 },
      extra: [{ key: 'softness', label: 'Softness', min: 0, max: 1, step: 0.05, default: 0.5, hint: 'How soft the edge is (the drawn edge also has its own torn noise)' }],
    },
    onDown(editor, s) {
      if (s.button !== 0) return;
      if (editor.doc.mode !== 'atlas') return;
      const by = revealByOf(editor);
      if (by === 'path') return pathDown(editor, s);
      if (by === 'territory') {
        const hit = editor.vectorIndex.hitTest(s.x, s.y, 0, { coll: 'regions' }).find((h) => h.dist === 0);
        if (!hit) {
          editor.notify(editor.doc.regions.length ? 'Click inside a territory to reveal all of it.' : 'This map has no territories yet - draw one with the territory tool (Y).', 'info');
          return;
        }
        sayIfUnchanged(editor, revealTerritory(editor, hit.item.id, { softness: softnessOf(editor), hide: !reveal }), reveal);
        return;
      }
      if (by === 'cell') {
        if (reveal && nothingHidden(editor)) return;
        cellPts = [{ x: s.x, y: s.y }];
        return;
      }
      if (reveal && !findUnexploredLayer(editor.doc)) {
        editor.notify('Nothing on this map is unexplored yet - hide some of it first (Shift+F, or Map › Hide everything).', 'info');
        return;
      }
      void ensureUnexploredLayer(editor); // synchronous in effect
      const layer = findUnexploredLayer(editor.doc);
      if (!layer) return;
      if (editor.activeLayerId !== layer.id) editor.setActiveLayer(layer.id);
      if (!editor.beginStroke(layer.id, reveal ? 'Reveal' : 'Hide (unexplored)')) return;
      sampler = strokeSamplerFor(editor, editor.toolOptions(id).size / 2, 0.2);
      for (const p of sampler.begin(s.x, s.y)) dab(editor, p.x, p.y, s);
    },
    onMove(editor, s) {
      if (cellPts) {
        cellPts.push({ x: s.x, y: s.y });
        return;
      }
      if (!sampler || !editor.stroking) return;
      for (const p of sampler.move(s.x, s.y)) dab(editor, p.x, p.y, s);
    },
    onUp(editor) {
      if (cellPts) {
        const pts = cellPts;
        cellPts = null;
        sayIfUnchanged(editor, revealCells(editor, pts, { hide: !reveal, size: editor.toolOptions(id).size }), reveal);
        return;
      }
      end(editor);
    },
    onHover(editor, s) {
      if (revealByOf(editor) !== 'path') return;
      const d = revealDraft(editor);
      if (!d.points.length) return;
      if (d.hover && d.hover.x === s.x && d.hover.y === s.y) return;
      d.hover = { x: s.x, y: s.y };
      d.version++;
    },
    onLeave(editor) {
      const d = revealDraft(editor);
      if (!d.hover) return;
      d.hover = null;
      d.version++;
    },
    onKey(editor, e) {
      if (revealByOf(editor) !== 'path') return false;
      const d = revealDraft(editor);
      if (!d.points.length) return false;
      if (e.key === 'Escape') {
        clearRevealDraft(editor);
        return true;
      }
      if (e.key === 'Enter') {
        sayIfUnchanged(editor, finishRevealPath(editor), reveal);
        return true;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        setDraftPoints(editor, d.points.slice(0, -2));
        return true;
      }
      return false;
    },
    onCancel(editor) {
      cellPts = null;
      lastClick = null;
      clearRevealDraft(editor);
      end(editor);
    },
    midDraft: (editor) => revealByOf(editor) === 'path' && revealDraft(editor).points.length >= 2,
  };
}

const guards = new WeakMap<Editor, () => void>();

export function registerUnexploredTools(editor: Editor): void {
  editor.registerTool(unexploredBrush(UNEXPLORED_REVEAL_TOOL_ID, true));
  editor.registerTool(unexploredBrush(UNEXPLORED_HIDE_TOOL_ID, false));
  if (!guards.has(editor)) guards.set(editor, installUnexploredGuard(editor));
  // New Map's "Start with everything unexplored": once, on the first open.
  void applyPendingUnexplored(editor);
}
