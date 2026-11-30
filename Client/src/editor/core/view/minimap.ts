/** Minimap viewport maths (Phase 9, Plan/06 §1): the canvas drawn into a small box in the editor's
 * bottom-right corner, with the camera's view as a draggable rectangle.
 *
 * Three spaces:
 *   - canvas (world) px: the map's image px, 0..width x 0..height;
 *   - minimap px: the box the render is drawn in (long edge = MINIMAP_SIZE, aspect kept);
 *   - screen px: the editor viewport (the Camera maps world -> screen: s = w * zoom + offset).
 *
 * Pure: no DOM, no Pixi. */

export const MINIMAP_SIZE = 256;
/** At least this many idle ms between two minimap renders after an edit (the user's call). */
export const MINIMAP_REFRESH_MS = 2000;

export interface Size {
  width: number;
  height: number;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CameraLike {
  x: number;
  y: number;
  zoom: number;
}

/** The minimap's own size for a canvas: aspect kept, long edge `size`, each side >= 1 px. */
export function minimapSize(canvas: Size, size = MINIMAP_SIZE): Size & { scale: number } {
  const long = Math.max(1, canvas.width, canvas.height);
  const scale = size / long;
  return { width: Math.max(1, Math.round(canvas.width * scale)), height: Math.max(1, Math.round(canvas.height * scale)), scale };
}

export function canvasToMinimap(p: { x: number; y: number }, canvas: Size, mini: Size): { x: number; y: number } {
  return { x: (p.x * mini.width) / Math.max(1, canvas.width), y: (p.y * mini.height) / Math.max(1, canvas.height) };
}

export function minimapToCanvas(p: { x: number; y: number }, canvas: Size, mini: Size): { x: number; y: number } {
  return { x: (p.x * canvas.width) / Math.max(1, mini.width), y: (p.y * canvas.height) / Math.max(1, mini.height) };
}

/** The camera's visible world rect, in minimap px, clipped to the minimap (null when the view
 * shows none of the canvas). `unclipped` is the full rect (it may hang off the minimap). */
export function viewportRect(cam: CameraLike, view: Size, canvas: Size, mini: Size): { clipped: Box | null; unclipped: Box } {
  const z = cam.zoom || 1;
  const wx = -cam.x / z;
  const wy = -cam.y / z;
  const ww = view.width / z;
  const wh = view.height / z;
  const tl = canvasToMinimap({ x: wx, y: wy }, canvas, mini);
  const br = canvasToMinimap({ x: wx + ww, y: wy + wh }, canvas, mini);
  const unclipped = { x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y };
  const x0 = Math.max(0, tl.x);
  const y0 = Math.max(0, tl.y);
  const x1 = Math.min(mini.width, br.x);
  const y1 = Math.min(mini.height, br.y);
  return { clipped: x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null, unclipped };
}

/** Clamp a world-space view centre so the canvas never leaves the viewport entirely: the centre
 * stays inside the canvas (a view larger than the canvas centres on it). */
export function clampCentre(c: { x: number; y: number }, viewWorld: Size, canvas: Size): { x: number; y: number } {
  const axis = (v: number, span: number, len: number) => (span >= len ? len / 2 : Math.min(len, Math.max(0, v)));
  return { x: axis(c.x, viewWorld.width, canvas.width), y: axis(c.y, viewWorld.height, canvas.height) };
}

/** The camera offset (x, y; zoom unchanged) that centres the view on minimap point `p`. */
export function cameraForMinimapPoint(p: { x: number; y: number }, cam: CameraLike, view: Size, canvas: Size, mini: Size): { x: number; y: number; zoom: number } {
  const z = cam.zoom || 1;
  const world = clampCentre(minimapToCanvas(p, canvas, mini), { width: view.width / z, height: view.height / z }, canvas);
  return { x: view.width / 2 - world.x * z, y: view.height / 2 - world.y * z, zoom: z };
}

/** Dragging the viewport rectangle: the pointer moved by (dx, dy) minimap px since `start`
 * (the camera when the drag began). The view follows the pointer 1:1 on the minimap. */
export function cameraForDrag(start: CameraLike, dx: number, dy: number, view: Size, canvas: Size, mini: Size): { x: number; y: number; zoom: number } {
  const z = start.zoom || 1;
  const startCentre = { x: (view.width / 2 - start.x) / z, y: (view.height / 2 - start.y) / z };
  const d = minimapToCanvas({ x: dx, y: dy }, canvas, mini);
  const world = clampCentre({ x: startCentre.x + d.x, y: startCentre.y + d.y }, { width: view.width / z, height: view.height / z }, canvas);
  return { x: view.width / 2 - world.x * z, y: view.height / 2 - world.y * z, zoom: z };
}

/** Is minimap point `p` inside the (clipped) viewport rectangle? Grabbing it drags; anywhere
 * else jumps. A tiny rectangle gets a few px of slack so it stays grabbable. */
export function hitsViewport(p: { x: number; y: number }, rect: Box | null, slack = 3): boolean {
  if (!rect) return false;
  return p.x >= rect.x - slack && p.x <= rect.x + rect.width + slack && p.y >= rect.y - slack && p.y <= rect.y + rect.height + slack;
}

/** A short settle after the newest edit, so a brush stroke in progress isn't rendered mid-dab. */
export const MINIMAP_SETTLE_MS = 400;

/** When to render next: `lastEditAt` (ms) is the newest edit, `lastRenderAt` the last render.
 * Renders never come closer together than MINIMAP_REFRESH_MS and wait MINIMAP_SETTLE_MS after the
 * newest edit (so a long session of edits still refreshes every ~2 s, never per frame); returns
 * the delay from `now`, or null when the minimap is current. The caller then waits for idle. */
export function nextRefreshDelay(now: number, lastEditAt: number, lastRenderAt: number, gap = MINIMAP_REFRESH_MS, settle = MINIMAP_SETTLE_MS): number | null {
  if (lastRenderAt >= lastEditAt) return null;
  const due = Math.max(lastEditAt + settle, lastRenderAt + gap);
  return Math.max(0, due - now);
}
