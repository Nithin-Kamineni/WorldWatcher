/** The editor camera: one uniform scale plus a translation, `screen = world * zoom + offset`.
 *
 * Pure and mutable on purpose. It is read and written on every pointer move and every frame,
 * so it never goes through React or a store (charter S1); the scene copies it onto the Pixi
 * render group once per frame. Zoom limits are Plan/04's 3-800%. */

export const MIN_ZOOM = 0.03;
export const MAX_ZOOM = 8;

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function clampZoom(zoom: number, min = MIN_ZOOM, max = MAX_ZOOM): number {
  if (!Number.isFinite(zoom)) return min;
  return Math.min(max, Math.max(min, zoom));
}

export class Camera {
  x = 0;
  y = 0;
  zoom = 1;
  /** Bumped on every change, so a renderer can skip work when nothing moved. */
  version = 0;

  readonly minZoom: number;
  readonly maxZoom: number;

  constructor(minZoom = MIN_ZOOM, maxZoom = MAX_ZOOM) {
    this.minZoom = minZoom;
    this.maxZoom = maxZoom;
  }

  set(x: number, y: number, zoom: number): void {
    this.x = x;
    this.y = y;
    this.zoom = clampZoom(zoom, this.minZoom, this.maxZoom);
    this.version++;
  }

  panBy(dx: number, dy: number): void {
    if (!dx && !dy) return;
    this.x += dx;
    this.y += dy;
    this.version++;
  }

  /** Zoom by `factor` keeping the world point under `screen` fixed (cursor-anchored zoom). */
  zoomAt(screen: Point, factor: number): void {
    const next = clampZoom(this.zoom * factor, this.minZoom, this.maxZoom);
    if (next === this.zoom) return;
    const world = this.screenToWorld(screen);
    this.zoom = next;
    this.x = screen.x - world.x * next;
    this.y = screen.y - world.y * next;
    this.version++;
  }

  /** Contain-fit a world rect into the viewport with `padding` screen px on each side. */
  fit(world: Rect, viewWidth: number, viewHeight: number, padding = 24): void {
    const w = Math.max(1, viewWidth - padding * 2);
    const h = Math.max(1, viewHeight - padding * 2);
    const zoom = clampZoom(Math.min(w / world.width, h / world.height), this.minZoom, this.maxZoom);
    this.zoom = zoom;
    this.x = (viewWidth - world.width * zoom) / 2 - world.x * zoom;
    this.y = (viewHeight - world.height * zoom) / 2 - world.y * zoom;
    this.version++;
  }

  screenToWorld(p: Point): Point {
    return { x: (p.x - this.x) / this.zoom, y: (p.y - this.y) / this.zoom };
  }

  worldToScreen(p: Point): Point {
    return { x: p.x * this.zoom + this.x, y: p.y * this.zoom + this.y };
  }

  /** The world rect the viewport currently shows. */
  visibleWorldRect(viewWidth: number, viewHeight: number): Rect {
    const tl = this.screenToWorld({ x: 0, y: 0 });
    return { x: tl.x, y: tl.y, width: viewWidth / this.zoom, height: viewHeight / this.zoom };
  }
}
