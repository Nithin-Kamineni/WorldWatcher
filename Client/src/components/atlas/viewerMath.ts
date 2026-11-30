/** Pure maths for the Atlas viewer (ED8): camera fit / zoom, the label threshold and declutter,
 * dashed outlines in screen space, and the detail-map outline list. No Pixi, no React -
 * `viewerMath.test.ts`.
 *
 * Coordinates: WORLD = the atlas document's canvas px (pins, territories and detail rects are
 * all stored there). The camera is `screen = world * scale + (x, y)`. */
import type { StageView } from '../../utils/mapCanvasMath';

export type { StageView };

export interface Size {
  width: number;
  height: number;
}

/** The camera that shows the whole map centred with a margin (screen px). */
export function fitView(world: Size, viewport: Size, margin = 24): StageView {
  const w = Math.max(1, viewport.width - margin * 2);
  const h = Math.max(1, viewport.height - margin * 2);
  const scale = Math.min(w / Math.max(1, world.width), h / Math.max(1, world.height));
  return { scale, x: (viewport.width - world.width * scale) / 2, y: (viewport.height - world.height * scale) / 2 };
}

/** Zoom limits: from half the fit (see the whole map small) to `maxScreenPerWorld` screen px per
 * world px (deep zoom on an 8K render). */
export function zoomLimits(fitScale: number, maxScreenPerWorld = 4): { min: number; max: number } {
  return { min: fitScale * 0.5, max: Math.max(fitScale * 2, maxScreenPerWorld) };
}

/** Zoom by `factor` keeping the world point under `at` (screen px) fixed, clamped to limits. */
export function zoomAt(view: StageView, factor: number, at: { x: number; y: number }, limits: { min: number; max: number }): StageView {
  const scale = Math.max(limits.min, Math.min(limits.max, view.scale * factor));
  const k = scale / view.scale;
  return { scale, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k };
}

/** Keep at least `keep` screen px of the map on screen, so a fling can't lose it. */
export function clampPan(view: StageView, world: Size, viewport: Size, keep = 80): StageView {
  const w = world.width * view.scale;
  const h = world.height * view.scale;
  const x = Math.min(viewport.width - keep, Math.max(keep - w, view.x));
  const y = Math.min(viewport.height - keep, Math.max(keep - h, view.y));
  return x === view.x && y === view.y ? view : { ...view, x, y };
}

/** The camera centred on a world point at `scale`. */
export function centreOn(p: { x: number; y: number }, scale: number, viewport: Size): StageView {
  return { scale, x: viewport.width / 2 - p.x * scale, y: viewport.height / 2 - p.y * scale };
}

export const screenToWorld = (p: { x: number; y: number }, v: StageView) => ({ x: (p.x - v.x) / v.scale, y: (p.y - v.y) / v.scale });
export const worldToScreen = (p: { x: number; y: number }, v: StageView) => ({ x: p.x * v.scale + v.x, y: p.y * v.scale + v.y });

/** Decided 2026-11-29: pin labels show on hover, and ALWAYS once zoomed in to 1.75x the fit (a
 * whole-world view would be a wall of text). Decluttered either way (`declutterLabels`). */
export const LABEL_ZOOM_FACTOR = 1.75;
export function labelsAlwaysOn(scale: number, fitScale: number): boolean {
  return scale >= fitScale * LABEL_ZOOM_FACTOR - 1e-9;
}

export interface LabelBox {
  id: string;
  /** Screen-space rect relative to any common origin (pan doesn't change the result). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Higher wins a collision (the hovered pin, then pins further down the screen = in front). */
  priority: number;
  /** An obstacle (a pin marker): always kept, never dropped, even when it overlaps another. */
  fixed?: boolean;
}

/** Greedy declutter: highest priority first, a label is kept when it overlaps no kept label
 * (with `gap` px of breathing room). Uses a uniform grid so 500 labels stay ~linear. Returns
 * the kept ids. */
export function declutterLabels(boxes: readonly LabelBox[], gap = 2, cell = 128): Set<string> {
  const order = boxes.slice().sort((a, b) => Number(!!b.fixed) - Number(!!a.fixed) || b.priority - a.priority || (a.id < b.id ? -1 : 1));
  const grid = new Map<string, LabelBox[]>();
  const kept = new Set<string>();
  const cellsOf = (b: LabelBox): string[] => {
    const out: string[] = [];
    const x0 = Math.floor((b.x - gap) / cell);
    const x1 = Math.floor((b.x + b.w + gap) / cell);
    const y0 = Math.floor((b.y - gap) / cell);
    const y1 = Math.floor((b.y + b.h + gap) / cell);
    for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) out.push(`${gx},${gy}`);
    return out;
  };
  const hit = (a: LabelBox, b: LabelBox) =>
    a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;
  for (const b of order) {
    const cells = cellsOf(b);
    let clash = false;
    if (!b.fixed) {
      for (const c of cells) {
        const list = grid.get(c);
        if (list && list.some((o) => hit(o, b))) {
          clash = true;
          break;
        }
      }
    }
    if (clash) continue;
    kept.add(b.id);
    for (const c of cells) {
      const list = grid.get(c);
      if (list) list.push(b);
      else grid.set(c, [b]);
    }
  }
  return kept;
}

/** A closed polyline (flat [x0, y0, ...] in screen px) cut into dash segments
 * `[ax, ay, bx, by]`, so a dashed outline stays the same on screen at every zoom. */
export function dashSegments(points: readonly number[], dash: number, gapLen: number, closed = true): number[][] {
  const out: number[][] = [];
  const n = points.length / 2;
  if (n < 2) return out;
  const period = dash + gapLen;
  let phase = 0; // distance into the current period
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const ax = points[i * 2];
    const ay = points[i * 2 + 1];
    const j = (i + 1) % n;
    const bx = points[j * 2];
    const by = points[j * 2 + 1];
    const len = Math.hypot(bx - ax, by - ay);
    if (len === 0) continue;
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    let t = 0;
    while (t < len) {
      if (phase < dash) {
        const run = Math.min(dash - phase, len - t);
        out.push([ax + ux * t, ay + uy * t, ax + ux * (t + run), ay + uy * (t + run)]);
        t += run;
        phase += run;
      } else {
        const run = Math.min(period - phase, len - t);
        t += run;
        phase += run;
      }
      if (phase >= period) phase -= period;
    }
  }
  return out;
}

export interface DetailOutline {
  /** The child map it opens. */
  projectId: string;
  name: string;
  /** Closed polygon in WORLD px (a rect's 4 corners, or a territory's outline). */
  points: number[];
}

/** Every detail-map outline of a map: children whose `parent.rect` lies in it (a rect), plus
 * territories that link a detail map not already drawn as a rect (their outline). */
export function detailOutlines(
  children: ReadonlyArray<{ id: string; name: string; rect: { x: number; y: number; width: number; height: number } | null }>,
  regions: ReadonlyArray<{ detailProjectId?: string; outline: number[]; name?: string }>,
  nameOf: (projectId: string) => string | undefined,
): DetailOutline[] {
  const out: DetailOutline[] = [];
  const seen = new Set<string>();
  for (const c of children) {
    if (!c.rect || !(c.rect.width > 0) || !(c.rect.height > 0)) continue;
    const { x, y, width: w, height: h } = c.rect;
    out.push({ projectId: c.id, name: c.name, points: [x, y, x + w, y, x + w, y + h, x, y + h] });
    seen.add(c.id);
  }
  for (const r of regions) {
    const id = r.detailProjectId;
    if (!id || seen.has(id) || r.outline.length < 6) continue;
    seen.add(id);
    out.push({ projectId: id, name: nameOf(id) ?? r.name ?? 'Detail map', points: r.outline });
  }
  return out;
}

/** Distance from p to segment ab. */
export function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Distance from p to a closed polygon's edge. */
export function distToOutline(points: readonly number[], px: number, py: number): number {
  let best = Infinity;
  const n = points.length / 2;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    best = Math.min(best, distToSegment(px, py, points[i * 2], points[i * 2 + 1], points[j * 2], points[j * 2 + 1]));
  }
  return best;
}

/** Bounds of a flat point list. */
export function boundsOfPoints(points: readonly number[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

// ---- Plan/10 GLB-S3: the blackout's legend row and the player preview's banner (text only;
// every number comes from the server - the view's `unexplored` and the GM summary).

/** "46%" for the legend. Never rounds a sliver to "0%" or a near-total to "100%". */
export function formatUnexploredPercent(fraction: number): string {
  const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  if (f === 0) return '0%';
  if (f < 0.01) return '<1%';
  if (f === 1) return '100%';
  if (f > 0.99) return '>99%';
  return `${Math.round(f * 100)}%`;
}

export interface HiddenCounts {
  pins: number;
  labels: number;
  territories: number;
  detailMaps: number;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The non-zero counts as an English list: "3 pins, 2 labels and 1 territory". Empty when nothing
 * is hidden. */
export function hiddenCountsList(h: HiddenCounts): string {
  const parts = [
    h.pins > 0 ? plural(h.pins, 'pin', 'pins') : '',
    h.labels > 0 ? plural(h.labels, 'label', 'labels') : '',
    h.territories > 0 ? plural(h.territories, 'territory', 'territories') : '',
    h.detailMaps > 0 ? plural(h.detailMaps, 'detail map', 'detail maps') : '',
  ].filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The player preview's banner (mock-up 5): "3 pins and 1 territory are under unexplored land and
 * hidden", or null when the blackout hides nothing. */
export function hiddenBannerText(h: HiddenCounts): string | null {
  const list = hiddenCountsList(h);
  if (!list) return null;
  const total = h.pins + h.labels + h.territories + h.detailMaps;
  return `${list} ${total === 1 ? 'is' : 'are'} under unexplored land and hidden`;
}
