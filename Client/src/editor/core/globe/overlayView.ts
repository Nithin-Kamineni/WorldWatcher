/** Where screen-space tool chrome is drawn (Plan/10 Session 3, GLB-S3): the flat camera or the
 * Globe view's projection. Overlays that draw image-px geometry in SCREEN px (the label caret and
 * selection, the river and lake previews) take one of these instead of reading `editor.camera`, so
 * the same drawing code serves both views:
 *
 *   - `key` changes whenever the image -> screen mapping changes (redraw only then);
 *   - `scale` is screen px per image px (at the globe's centre) - sampling density and handle
 *     sizes;
 *   - `project` maps an image point to canvas px, null on the globe's far side. Image x outside
 *     0..W is fine on the globe (longitude wraps), so a shape crossing the seam just continues.
 *
 * `projectRuns` splits a projected polyline into the parts that face the viewer. Pure; no Pixi, no
 * React. */
import type { Editor } from '../Editor';
import { globeScreenPerImagePx } from './globeMath';
import { globeShown, globeUi } from './globeState';

export type ImageProjector = (x: number, y: number) => { x: number; y: number } | null;

export interface OverlayView {
  readonly key: string;
  readonly scale: number;
  readonly project: ImageProjector;
  /** The globe view (else flat). */
  readonly globe: boolean;
}

/** A globe point this close to the horizon (view-space z) counts as hidden: lines there would
 * squash into the limb. */
export const HORIZON_DEPTH = 0.01;

export function flatOverlayView(editor: Pick<Editor, 'camera'>): OverlayView {
  const c = editor.camera;
  const z = c.zoom;
  const x0 = c.x;
  const y0 = c.y;
  return { key: `f${c.version}`, scale: z, project: (x, y) => ({ x: x * z + x0, y: y * z + y0 }), globe: false };
}

export function globeOverlayView(editor: Editor): OverlayView {
  const cam = globeUi(editor).camera;
  const { width: W, height: H } = editor.doc.canvas;
  return {
    key: `g${cam.version}|${cam.width}x${cam.height}|${W}x${H}`,
    scale: globeScreenPerImagePx(cam, H),
    project: (x, y) => {
      const s = cam.imageToScreen(x, y, W, H);
      return s.depth > HORIZON_DEPTH ? { x: s.x, y: s.y } : null;
    },
    globe: true,
  };
}

/** The view that is on screen. */
export function currentOverlayView(editor: Editor): OverlayView {
  return globeShown(editor) ? globeOverlayView(editor) : flatOverlayView(editor);
}

export interface ProjectedRuns {
  /** Screen-px runs [x0, y0, x1, y1, ...], each >= 2 points. */
  runs: number[][];
  /** Every point projected (a closed shape can be filled). */
  complete: boolean;
}

/** Project a flat image-px polyline [x0, y0, x1, y1, ...]: hidden points split it into runs.
 * `closed` joins the last point back to the first - into the first run when the whole ring shows,
 * or by stitching the tail run onto the head run when only the middle is hidden. */
export function projectRuns(xy: ArrayLike<number>, project: ImageProjector, closed = false): ProjectedRuns {
  const runs: number[][] = [];
  let cur: number[] | null = null;
  let complete = true;
  const n = Math.floor(xy.length / 2);
  let firstShows = false;
  for (let i = 0; i < n; i++) {
    const p = project(xy[2 * i], xy[2 * i + 1]);
    if (!p) {
      complete = false;
      if (cur) runs.push(cur);
      cur = null;
      continue;
    }
    if (i === 0) firstShows = true;
    if (!cur) cur = [];
    cur.push(p.x, p.y);
  }
  const lastShows = !!cur;
  if (cur) runs.push(cur);
  if (closed && n > 2) {
    if (complete) runs[0].push(runs[0][0], runs[0][1]);
    else if (firstShows && lastShows && runs.length >= 2) {
      // The ring's first and last points both show: the tail run continues into the head run.
      const tail = runs.pop()!;
      runs[0] = tail.concat(runs[0]);
    }
  }
  return { runs: runs.filter((r) => r.length >= 4), complete };
}

/** A closed ring [x0, y0, ...] with every edge split into `steps` (the closing edge included; the
 * first point is not repeated) - so a box projected onto the globe bends with the sphere. */
export function densifyRing(xy: readonly number[], steps: number): number[] {
  const n = xy.length >> 1;
  const k = Math.max(1, Math.floor(steps));
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const x0 = xy[2 * i];
    const y0 = xy[2 * i + 1];
    const j = (i + 1) % n;
    const x1 = xy[2 * j];
    const y1 = xy[2 * j + 1];
    for (let s = 0; s < k; s++) out.push(x0 + ((x1 - x0) * s) / k, y0 + ((y1 - y0) * s) / k);
  }
  return out;
}

/** Project a closed polygon whose every corner must show (small shapes: caret, selection quads,
 * boxes); null when any corner is hidden. */
export function projectPolygon(xy: ArrayLike<number>, project: ImageProjector): number[] | null {
  const out: number[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) {
    const p = project(xy[i], xy[i + 1]);
    if (!p) return null;
    out.push(p.x, p.y);
  }
  return out;
}

// ------------------------------------------------------------------ draping art on the sphere

/** The grid's vertex positions for an image rect, projected; returns the smallest view depth. */
export function drapeGrid(
  out: Float32Array,
  rect: { x: number; y: number; width: number; height: number },
  n: number,
  project: (x: number, y: number) => { x: number; y: number; depth: number },
): number {
  let minDepth = Infinity;
  let o = 0;
  for (let j = 0; j <= n; j++) {
    const y = rect.y + (rect.height * j) / n;
    for (let i = 0; i <= n; i++) {
      const s = project(rect.x + (rect.width * i) / n, y);
      out[o++] = s.x;
      out[o++] = s.y;
      if (s.depth < minDepth) minDepth = s.depth;
    }
  }
  return minDepth;
}

/** Triangle indices of an n x n grid of (n + 1)² vertices, row-major. */
export function gridIndices(n: number): Uint32Array {
  const idx = new Uint32Array(n * n * 6);
  let o = 0;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i;
      const b = a + 1;
      const c = a + n + 1;
      const d = c + 1;
      idx[o++] = a;
      idx[o++] = b;
      idx[o++] = d;
      idx[o++] = a;
      idx[o++] = d;
      idx[o++] = c;
    }
  }
  return idx;
}
