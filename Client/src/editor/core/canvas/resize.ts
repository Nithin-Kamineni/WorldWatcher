/** Canvas resize / crop (Phase 9): the pure half. Given the old and new canvas, an anchor and
 * "scale content" vs "keep content", this works out ONE affine map p' = p * (sx, sy) + (ox, oy)
 * and applies it to everything with a coordinate: raster tiles, stamps, paths, territories,
 * shapes, labels, overlays, pins, walls, doors, lights, the grid and the units.
 *
 *   - scale content: the whole map is stretched to the new size (sx = W'/W, sy = H'/H, no shift).
 *     Sizes (stamp scale, line widths, label size, grid square) follow the mean factor, and the
 *     units per pixel shrink by it, so distances read the same in miles / feet.
 *   - keep content: everything stays 1:1 and is shifted by the anchor; the raster is cropped or
 *     padded with empty (zero) px. Items whose bounds no longer touch the canvas are removed.
 *   - crop: keep content with an explicit rectangle (offset = -rect.x, -rect.y).
 *
 * Offsets are rounded to RASTER_ALIGN image px so every mask store (1:2, 1:4) shifts by whole
 * mask px - a shift is then an exact byte copy, never a resample.
 *
 * Pure: no DOM, no Pixi. The editor side (`resizeCommand.ts`) records it as one undo step. */
import { tileKey } from '../../../engine/maskTiles';
import type { RiverItem } from '../document/rivers';
import { resampleTiles } from '../atlas/detailResample';
import { MAX_CANVAS, MIN_CANVAS } from '../document/createDocument';
import type { PlacedObject } from '../document/objects';
import type { CanvasSpec, MapProjectDoc } from '../document/types';
import type { VectorCollection, VectorItemMap } from '../document/vector';

export type Anchor = 'nw' | 'n' | 'ne' | 'w' | 'c' | 'e' | 'sw' | 's' | 'se';
export const ANCHORS: readonly Anchor[] = ['nw', 'n', 'ne', 'w', 'c', 'e', 'sw', 's', 'se'];

/** Image px every offset is a multiple of (1:4 colour stores shift by whole mask px). */
export const RASTER_ALIGN = 8;

export interface ResizePlan {
  from: { width: number; height: number };
  to: { width: number; height: number };
  sx: number;
  sy: number;
  /** Uniform factor for sizes (the geometric mean of sx and sy). */
  s: number;
  ox: number;
  oy: number;
  scaleContent: boolean;
}

export function clampSide(n: number): number {
  return Math.max(MIN_CANVAS, Math.min(MAX_CANVAS, Math.round(Number.isFinite(n) ? n : MIN_CANVAS)));
}

/** Fraction of the size change that goes left / up for an anchor (0, 0.5 or 1). */
export function anchorFractions(anchor: Anchor): { fx: number; fy: number } {
  const col = anchor.endsWith('w') ? 0 : anchor.endsWith('e') ? 1 : 0.5;
  const row = anchor.startsWith('n') ? 0 : anchor.startsWith('s') ? 1 : 0.5;
  return { fx: col, fy: row };
}

const align = (v: number) => Math.round(v / RASTER_ALIGN) * RASTER_ALIGN;

/** Content offset for keep-content: the old canvas sits at the anchor inside the new one. */
export function anchorOffset(from: { width: number; height: number }, to: { width: number; height: number }, anchor: Anchor): { ox: number; oy: number } {
  const { fx, fy } = anchorFractions(anchor);
  return { ox: align((to.width - from.width) * fx), oy: align((to.height - from.height) * fy) };
}

export function planResize(from: { width: number; height: number }, to: { width: number; height: number }, anchor: Anchor, scaleContent: boolean): ResizePlan {
  const target = { width: clampSide(to.width), height: clampSide(to.height) };
  if (scaleContent) {
    const sx = target.width / from.width;
    const sy = target.height / from.height;
    return { from, to: target, sx, sy, s: Math.sqrt(sx * sy), ox: 0, oy: 0, scaleContent: true };
  }
  const { ox, oy } = anchorOffset(from, target, anchor);
  return { from, to: target, sx: 1, sy: 1, s: 1, ox, oy, scaleContent: false };
}

/** Crop to a rectangle of the current canvas (image px), clamped and aligned. */
export function planCrop(from: { width: number; height: number }, rect: { x: number; y: number; width: number; height: number }): ResizePlan {
  const x = Math.max(0, Math.min(from.width - MIN_CANVAS, align(rect.x)));
  const y = Math.max(0, Math.min(from.height - MIN_CANVAS, align(rect.y)));
  const width = clampSide(Math.min(rect.width, from.width - x));
  const height = clampSide(Math.min(rect.height, from.height - y));
  return { from, to: { width, height }, sx: 1, sy: 1, s: 1, ox: -x, oy: -y, scaleContent: false };
}

export function isIdentity(p: ResizePlan): boolean {
  return p.from.width === p.to.width && p.from.height === p.to.height && p.ox === 0 && p.oy === 0;
}

// ------------------------------------------------------------------------------ points

const r3 = (v: number) => Math.round(v * 1000) / 1000;

export function mapX(p: ResizePlan, x: number): number {
  return r3(x * p.sx + p.ox);
}

export function mapY(p: ResizePlan, y: number): number {
  return r3(y * p.sy + p.oy);
}

export function mapFlat(p: ResizePlan, pts: readonly number[]): number[] {
  const out = new Array<number>(pts.length);
  for (let i = 0; i + 1 < pts.length; i += 2) {
    out[i] = mapX(p, pts[i]);
    out[i + 1] = mapY(p, pts[i + 1]);
  }
  return out;
}

/** Bounds of a flat point list. */
function flatBounds(pts: readonly number[]): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]);
    x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]);
    y1 = Math.max(y1, pts[i + 1]);
  }
  return { x0, y0, x1, y1 };
}

/** Does a box (new image px) touch the new canvas? `pad` widens the box (a stamp's reach). */
function touches(p: ResizePlan, b: { x0: number; y0: number; x1: number; y1: number }, pad = 0): boolean {
  return b.x1 + pad >= 0 && b.y1 + pad >= 0 && b.x0 - pad <= p.to.width && b.y0 - pad <= p.to.height;
}

const sz = (p: ResizePlan, v: number) => r3(v * p.s);

/** A recorded river (document/rivers.ts) under the plan, or null when its course leaves the
 * canvas entirely. Its water is remapped with the freshwater tiles like any other raster, so this
 * only has to keep the RECORD honest - a re-draw erases where the river actually is. */
export function mapRiver(p: ResizePlan, r: RiverItem): RiverItem | null {
  const points = mapFlat(p, r.points);
  const b = flatBounds(points);
  if (!p.scaleContent && !touches(p, b, (r.width * p.s) / 2 + r.meander * p.s)) return null;
  return { ...r, points, width: sz(p, r.width), meander: sz(p, r.meander) };
}

// ------------------------------------------------------------------------------ objects

/** A stamp under the plan, or null when it lands off the canvas (keep content only). */
export function mapObject(p: ResizePlan, o: PlacedObject): PlacedObject | null {
  const x = mapX(p, o.x);
  const y = mapY(p, o.y);
  if (!p.scaleContent && !touches(p, { x0: x, y0: y, x1: x, y1: y }, 64)) return null;
  const out: PlacedObject = { ...o, x, y };
  if (p.scaleContent && p.s !== 1) out.scale = r3((o.scale ?? 1) * p.s);
  return out;
}

// ------------------------------------------------------------------------------ vector items

type AnyItem = VectorItemMap[VectorCollection];

/** One vector item under the plan, or null when it lands off the canvas (keep content only). */
export function mapVectorItem<C extends VectorCollection>(p: ResizePlan, coll: C, item: VectorItemMap[C]): VectorItemMap[C] | null {
  const out = mapAny(p, coll, item as AnyItem);
  return out as VectorItemMap[C] | null;
}

function mapAny(p: ResizePlan, coll: VectorCollection, item: AnyItem): AnyItem | null {
  const keep = (b: { x0: number; y0: number; x1: number; y1: number }, pad = 0) => p.scaleContent || touches(p, b, pad);
  const pt = (x: number, y: number) => ({ x0: x, y0: y, x1: x, y1: y });
  switch (coll) {
    case 'paths': {
      const it = item as VectorItemMap['paths'];
      const points = mapFlat(p, it.points);
      return keep(flatBounds(points)) ? { ...it, points, width: sz(p, it.width) } : null;
    }
    case 'regions': {
      const it = item as VectorItemMap['regions'];
      const points = mapFlat(p, it.points);
      return keep(flatBounds(points)) ? { ...it, points, borderWidth: sz(p, it.borderWidth) } : null;
    }
    case 'walls':
    case 'doors': {
      const it = item as VectorItemMap['walls'];
      const points = mapFlat(p, it.points);
      return keep(flatBounds(points)) ? { ...it, points } : null;
    }
    case 'shapes': {
      const it = item as VectorItemMap['shapes'];
      const points = mapFlat(p, it.points);
      const out: VectorItemMap['shapes'] = { ...it, points };
      if (it.box) out.box = { ...it.box, cx: mapX(p, it.box.cx), cy: mapY(p, it.box.cy), rx: r3(it.box.rx * p.sx), ry: r3(it.box.ry * p.sy) };
      if (it.border) out.border = { ...it.border, width: sz(p, it.border.width) };
      const b = it.box ? { x0: out.box!.cx - out.box!.rx, y0: out.box!.cy - out.box!.ry, x1: out.box!.cx + out.box!.rx, y1: out.box!.cy + out.box!.ry } : flatBounds(points);
      return keep(b) ? out : null;
    }
    case 'labels': {
      const it = item as VectorItemMap['labels'];
      const x = mapX(p, it.x);
      const y = mapY(p, it.y);
      const out: VectorItemMap['labels'] = { ...it, x, y, size: sz(p, it.size) };
      if (it.spline) out.spline = it.spline.map((v, i) => r3(v * (i % 2 ? p.sy : p.sx)));
      return keep(pt(x, y), it.size * 4) ? out : null;
    }
    case 'pins': {
      const it = item as VectorItemMap['pins'];
      const x = mapX(p, it.x);
      const y = mapY(p, it.y);
      return keep(pt(x, y)) ? { ...it, x, y } : null;
    }
    case 'lights': {
      // Radii are in FEET (5e bright / dim): they follow the grid, not the px.
      const it = item as VectorItemMap['lights'];
      const x = mapX(p, it.x);
      const y = mapY(p, it.y);
      return keep(pt(x, y)) ? { ...it, x, y } : null;
    }
    case 'overlays':
      return mapOverlay(p, item as VectorItemMap['overlays']);
  }
  return item;
}

function mapOverlay(p: ResizePlan, it: VectorItemMap['overlays']): VectorItemMap['overlays'] | null {
  const keep = (x: number, y: number, pad: number) => p.scaleContent || touches(p, { x0: x, y0: y, x1: x, y1: y }, pad);
  switch (it.kind) {
    case 'frame':
      return it; // drawn around the whole canvas, whatever its size
    case 'box': {
      const cx = mapX(p, it.cx);
      const cy = mapY(p, it.cy);
      const rx = r3(it.rx * p.sx);
      const ry = r3(it.ry * p.sy);
      return keep(cx, cy, Math.max(rx, ry)) ? { ...it, cx, cy, rx, ry } : null;
    }
    case 'compass': {
      const x = mapX(p, it.x);
      const y = mapY(p, it.y);
      return keep(x, y, it.size) ? { ...it, x, y, size: sz(p, it.size) } : null;
    }
    case 'windrose': {
      const x = mapX(p, it.x);
      const y = mapY(p, it.y);
      return keep(x, y, it.outerRadius) ? { ...it, x, y, innerRadius: sz(p, it.innerRadius), outerRadius: sz(p, it.outerRadius), lineWidth: sz(p, it.lineWidth) } : null;
    }
    case 'scaleBar': {
      // segmentUnits stay: the units per pixel change with the scale, so the bar's px length follows.
      const x = mapX(p, it.x);
      const y = mapY(p, it.y);
      return keep(x, y, 512) ? { ...it, x, y, height: sz(p, it.height), lineWidth: sz(p, it.lineWidth), fontSize: sz(p, it.fontSize) } : null;
    }
    case 'trace': {
      const cx = mapX(p, it.cx);
      const cy = mapY(p, it.cy);
      return { ...it, cx, cy, scale: r3(it.scale * p.s) }; // a reference picture: never dropped
    }
  }
  return it;
}

// ------------------------------------------------------------------------------ canvas spec

/** The new canvas spec: size, units per pixel, grid square and offset. */
export function mapCanvasSpec(p: ResizePlan, c: CanvasSpec): CanvasSpec {
  const grid = { ...c.grid };
  if (p.scaleContent) {
    grid.pxPerSquare = r3(c.grid.pxPerSquare * p.s);
    grid.lineWidth = r3(c.grid.lineWidth * p.s);
    grid.offsetX = r3(c.grid.offsetX * p.sx);
    grid.offsetY = r3(c.grid.offsetY * p.sy);
  } else {
    // The grid stays on the content: shift by the offset, folded into one cell.
    const cell = Math.max(1, c.grid.pxPerSquare);
    const fold = (v: number) => r3(((v % cell) + cell) % cell);
    grid.offsetX = fold(c.grid.offsetX + p.ox);
    grid.offsetY = fold(c.grid.offsetY + p.oy);
  }
  const out: CanvasSpec = { ...c, width: p.to.width, height: p.to.height, units: { ...c.units, perPixel: p.scaleContent ? c.units.perPixel / p.s : c.units.perPixel }, grid };
  // Plan/10: a globe map is 2:1 by definition - a resize to any other shape makes it flat again.
  if (out.projection === 'equirect' && out.width !== 2 * out.height) delete out.projection;
  return out;
}

/** A detail map's crop in its PARENT's px: the new canvas covers a different part of the parent
 * when content is kept and shifted; a scaled canvas still covers the same rect. */
export function mapParentRect(p: ResizePlan, parent: MapProjectDoc['parent']): MapProjectDoc['parent'] {
  if (!parent || p.scaleContent) return parent;
  const kx = parent.rect.width / p.from.width;
  const ky = parent.rect.height / p.from.height;
  return { ...parent, rect: { x: r3(parent.rect.x - p.ox * kx), y: r3(parent.rect.y - p.oy * ky), width: r3(p.to.width * kx), height: r3(p.to.height * ky) } };
}

// ------------------------------------------------------------------------------ raster

export interface StoreShape {
  tileSize: number;
  channels: 1 | 4;
  /** Mask px per image px. */
  scale: number;
}

const maskSide = (imagePx: number, scale: number) => Math.ceil(imagePx * scale);

/** Remap one store's tiles (keyed by tileKey) under the plan: a byte copy for keep content, a
 * bilinear resample (detailResample, integer weights) for scale content. Returns the non-empty
 * tiles of the new store. */
export function remapTiles(p: ResizePlan, store: StoreShape, tiles: Map<number, Uint8Array>): Map<number, Uint8Array> {
  const srcW = maskSide(p.from.width, store.scale);
  const srcH = maskSide(p.from.height, store.scale);
  const dstW = maskSide(p.to.width, store.scale);
  const dstH = maskSide(p.to.height, store.scale);
  if (!tiles.size) return new Map();
  if (p.scaleContent) {
    const out = resampleTiles({
      source: { tileSize: store.tileSize, channels: store.channels, maskWidth: srcW, maskHeight: srcH, tiles },
      target: { src: { x: 0, y: 0, width: srcW, height: srcH }, dstWidth: dstW, dstHeight: dstH },
    });
    return new Map(out);
  }
  return shiftTiles(store, tiles, srcW, srcH, dstW, dstH, Math.round(p.ox * store.scale), Math.round(p.oy * store.scale));
}

/** Integer shift: destination px (x, y) = source px (x - dx, y - dy); outside the source (or past
 * its canvas) reads 0. Tiles that end up all zero are dropped. */
export function shiftTiles(store: Pick<StoreShape, 'tileSize' | 'channels'>, tiles: Map<number, Uint8Array>, srcW: number, srcH: number, dstW: number, dstH: number, dx: number, dy: number): Map<number, Uint8Array> {
  const ts = store.tileSize;
  const ch = store.channels;
  const out = new Map<number, Uint8Array>();
  for (const [key, src] of tiles) {
    const stx = key % 65536;
    const sty = Math.floor(key / 65536);
    // The part of this source tile inside the source canvas.
    const sx0 = stx * ts;
    const sy0 = sty * ts;
    const sx1 = Math.min(srcW, sx0 + ts);
    const sy1 = Math.min(srcH, sy0 + ts);
    // ... and of that, the part inside the destination canvas once shifted.
    const x0 = Math.max(sx0, -dx);
    const y0 = Math.max(sy0, -dy);
    const x1 = Math.min(sx1, dstW - dx);
    const y1 = Math.min(sy1, dstH - dy);
    if (x1 <= x0 || y1 <= y0) continue;
    for (let y = y0; y < y1; ) {
      const ny = y + dy;
      const ty = Math.floor(ny / ts);
      const yEnd = Math.min(y1, (ty + 1) * ts - dy);
      for (let x = x0; x < x1; ) {
        const nx = x + dx;
        const tx = Math.floor(nx / ts);
        const xEnd = Math.min(x1, (tx + 1) * ts - dx);
        const k = tileKey(tx, ty);
        let dst = out.get(k);
        if (!dst) {
          dst = new Uint8Array(ts * ts * ch);
          out.set(k, dst);
        }
        const n = (xEnd - x) * ch;
        for (let yy = y; yy < yEnd; yy++) {
          const s = ((yy - sy0) * ts + (x - sx0)) * ch;
          const d = ((yy + dy - ty * ts) * ts + (nx - tx * ts)) * ch;
          dst.set(src.subarray(s, s + n), d);
        }
        x = xEnd;
      }
      y = yEnd;
    }
  }
  for (const [k, t] of out) {
    let any = false;
    for (let i = 0; i < t.length; i++)
      if (t[i]) {
        any = true;
        break;
      }
    if (!any) out.delete(k);
  }
  return out;
}

/** Image px of a new canvas that came from the old one (keep content): for UI previews. */
export function keptRect(p: ResizePlan): { x: number; y: number; width: number; height: number } | null {
  if (p.scaleContent) return { x: 0, y: 0, width: p.to.width, height: p.to.height };
  const x0 = Math.max(0, p.ox);
  const y0 = Math.max(0, p.oy);
  const x1 = Math.min(p.to.width, p.ox + p.from.width);
  const y1 = Math.min(p.to.height, p.oy + p.from.height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}
