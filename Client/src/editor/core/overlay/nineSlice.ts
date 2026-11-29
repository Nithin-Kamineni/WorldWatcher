/** 9-slice maths for boxes / cartouches and the map frame (Phase 6, Plan/01 §11, WD box_tool /
 * frame): the texture is cut by its four margins into 4 fixed corners, 4 edges and a centre.
 *
 *   - Corners are drawn at the destination margins, never stretched.
 *   - Edges TILE-FIT by default (Godot NinePatchRect AXIS_STRETCH_MODE_TILE_FIT, what WD's
 *     dotted / woven / checkered borders need): a whole number of repeats along the edge, each
 *     scaled by the margin's scale (so a dot stays round) and stretched a little so the last
 *     repeat ends exactly at the corner. 'stretch' is one quad per edge.
 *   - The centre stretches (a box's paper), tiles, or is skipped ('none': every WD frame's centre
 *     is fully transparent - checked 2026-11-29 - so the frame never draws a canvas-sized quad).
 *
 * Margins (WD `.wonderdraft_9patch`, texture px) and texture sizes are baked here as numbers so
 * the geometry (index, hit tests) is synchronous and pure; `GET /api/editor-textures/{frames|boxes}/_meta`
 * serves the same table from the extracted art. The PNGs themselves are never bundled.
 *
 * SIZE RULES (WD's margins are authored for its own small maps; ours are up to 8K):
 *   - Box: destination margin = texture margin x `marginScale` x (long canvas edge / 4096). A
 *     4096 map (WD's usual export) draws the art 1:1; an 8K map doubles it, the same as a label.
 *   - Frame: destination margin = texture margin / texture width x 10 % of the long canvas edge x
 *     `scale`. WD's own frame on a 4096 map is ~3 % of the long edge thick (screenshot 24); celtic
 *     dotted (291 / 1024 = 28 %) gives 2.8 %, the 256 px frames (64 / 256) 2.5 %. It is a fraction
 *     of the map, so a frame looks the same on 2K and 8K.
 *   - A destination smaller than its two margins scales both margins down in proportion (a tiny
 *     box keeps its corners whole instead of overlapping them).
 *
 * Pure; `nineSlice.test.ts`. */
import { BOX_TEXTURES, FRAME_TEXTURES, type BoxItem, type FrameItem } from '../document/overlays';

export interface NinePatch {
  /** Texture size, px. */
  w: number;
  h: number;
  /** Margins, texture px. */
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type NinePatchKind = 'frames' | 'boxes';

const sq = (size: number, m: number): NinePatch => ({ w: size, h: size, top: m, right: m, bottom: m, left: m });

/** WD's 9-patch table (raw/textures/{frames,boxes}/.wonderdraft_9patch + the PNG sizes). */
export const NINE_PATCHES: Record<NinePatchKind, Readonly<Record<string, NinePatch>>> = {
  frames: {
    celtic_dotted: sq(1024, 291),
    celtic_leaves: sq(1024, 286),
    celtic_woven_1: sq(1024, 256),
    celtic_woven_2: sq(1024, 256),
    checkered_opaque: sq(256, 64),
    checkered_transparent: sq(256, 64),
    double_pen_opaque: sq(256, 64),
    double_pen_transparent: sq(256, 64),
    double_pen_vignette: sq(256, 96),
    entwined_corner_opaque: sq(256, 88),
    entwined_corner_transparent: sq(256, 88),
    hatch_opaque: sq(256, 64),
    hatch_transparent: sq(256, 64),
    old_ink_opaque: sq(256, 64),
    old_ink_transparent: sq(256, 64),
    solid_line_opaque: sq(256, 64),
    solid_line_tansparent: sq(256, 64),
  },
  boxes: {
    checkered_opaque: sq(466, 41),
    double_pen_opaque: { w: 418, h: 416, top: 16, bottom: 16, left: 17, right: 17 },
    entwined_corner_opaque: sq(462, 72),
    fancy_paper: sq(512, 16),
    old_ink_opaque: sq(450, 33),
    solid_line_opaque: sq(416, 16),
  },
};

/** Human names for pickers (WD's `name`). */
export function textureTitle(name: string): string {
  return name
    .replace('tansparent', 'transparent')
    .split('_')
    .map((w) => (/^\d+$/.test(w) ? w : w[0].toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Where a box texture lives: a BOX_TEXTURES name is a box, a FRAME_TEXTURES one a frame used as
 * a big cartouche; anything else falls back to fancy paper. */
export function boxTextureSource(texture: string): { kind: NinePatchKind; name: string; patch: NinePatch } {
  if ((BOX_TEXTURES as readonly string[]).includes(texture)) return { kind: 'boxes', name: texture, patch: NINE_PATCHES.boxes[texture] };
  if ((FRAME_TEXTURES as readonly string[]).includes(texture)) return { kind: 'frames', name: texture, patch: NINE_PATCHES.frames[texture] };
  return { kind: 'boxes', name: 'fancy_paper', patch: NINE_PATCHES.boxes.fancy_paper };
}

/** A frame texture (unknown names fall back to celtic dotted). */
export function frameTextureSource(texture: string): { kind: 'frames'; name: string; patch: NinePatch } {
  const name = (FRAME_TEXTURES as readonly string[]).includes(texture) ? texture : 'celtic_dotted';
  return { kind: 'frames', name, patch: NINE_PATCHES.frames[name] };
}

interface CanvasSize {
  canvasWidth: number;
  canvasHeight: number;
}

/** Box art scale: 1 at a 4096 px long edge. */
export function boxMapScale(ctx: CanvasSize): number {
  return Math.max(ctx.canvasWidth, ctx.canvasHeight) / 4096;
}

/** Scale both margins of an axis down when they don't fit `size`. */
export function clampMargins(m: Margins, w: number, h: number): Margins {
  const out = { ...m };
  const sx = out.left + out.right;
  if (sx > w && sx > 0) {
    const k = Math.max(0, w) / sx;
    out.left *= k;
    out.right *= k;
  }
  const sy = out.top + out.bottom;
  if (sy > h && sy > 0) {
    const k = Math.max(0, h) / sy;
    out.top *= k;
    out.bottom *= k;
  }
  return out;
}

const scaled = (p: NinePatch, k: number): Margins => ({ top: p.top * k, right: p.right * k, bottom: p.bottom * k, left: p.left * k });

/** A box's destination margins, image px (clamped to its size). */
export function boxMargins(item: Pick<BoxItem, 'texture' | 'rx' | 'ry' | 'marginScale'>, ctx: CanvasSize): Margins {
  const { patch } = boxTextureSource(item.texture);
  return clampMargins(scaled(patch, (item.marginScale ?? 1) * boxMapScale(ctx)), item.rx * 2, item.ry * 2);
}

/** The frame's destination margins, image px (never more than a quarter of the canvas). */
export function frameMargins(item: Pick<FrameItem, 'texture' | 'scale'>, ctx: CanvasSize): Margins {
  const { patch } = frameTextureSource(item.texture);
  const k = (0.1 * Math.max(ctx.canvasWidth, ctx.canvasHeight) * (item.scale ?? 1)) / patch.w;
  return clampMargins(scaled(patch, k), ctx.canvasWidth / 2, ctx.canvasHeight / 2);
}

export type AxisMode = 'stretch' | 'tile';

export interface NineSliceOptions {
  edges?: AxisMode;
  centre?: AxisMode | 'none';
  /** Upper bound on repeats along one edge (a huge frame with a tiny scale). Default 256. */
  maxTiles?: number;
}

export interface NineSliceMesh {
  /** Local px, (0, 0) = the destination's top-left. */
  positions: Float32Array;
  /** Normalised texture coordinates. */
  uvs: Float32Array;
  indices: Uint32Array;
  quads: number;
}

/** How many repeats of a source run of `srcLen` px, drawn at scale `k`, fit `destLen` (>= 1). */
export function tileCount(destLen: number, srcLen: number, k: number, max = 256): number {
  const tile = srcLen * k;
  if (!(tile > 0) || !(destLen > 0)) return 1;
  return Math.max(1, Math.min(max, Math.round(destLen / tile)));
}

/** The 9-slice of `patch` into a w x h destination with destination margins `m` (already
 * clamped). Zero-size cells are skipped. */
export function nineSliceMesh(w: number, h: number, patch: NinePatch, m: Margins, opts: NineSliceOptions = {}): NineSliceMesh {
  const edges = opts.edges ?? 'tile';
  const centre = opts.centre ?? 'stretch';
  const max = opts.maxTiles ?? 256;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const quad = (x0: number, y0: number, x1: number, y1: number, u0: number, v0: number, u1: number, v1: number) => {
    if (x1 - x0 <= 1e-6 || y1 - y0 <= 1e-6 || u1 - u0 <= 0 || v1 - v0 <= 0) return;
    const b = pos.length / 2;
    pos.push(x0, y0, x1, y0, x1, y1, x0, y1);
    uv.push(u0 / patch.w, v0 / patch.h, u1 / patch.w, v0 / patch.h, u1 / patch.w, v1 / patch.h, u0 / patch.w, v1 / patch.h);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  // Destination and source cut lines.
  const dx = [0, m.left, w - m.right, w];
  const dy = [0, m.top, h - m.bottom, h];
  const sx = [0, patch.left, patch.w - patch.right, patch.w];
  const sy = [0, patch.top, patch.h - patch.bottom, patch.h];
  const srcMidW = sx[2] - sx[1];
  const srcMidH = sy[2] - sy[1];
  // A run along x from column 1 (the middle), split into tiles.
  const runX = (y0: number, y1: number, v0: number, v1: number, k: number, mode: AxisMode) => {
    const len = dx[2] - dx[1];
    const n = mode === 'tile' ? tileCount(len, srcMidW, k, max) : 1;
    for (let i = 0; i < n; i++) quad(dx[1] + (len * i) / n, y0, dx[1] + (len * (i + 1)) / n, y1, sx[1], v0, sx[2], v1);
  };
  const runY = (x0: number, x1: number, u0: number, u1: number, k: number, mode: AxisMode) => {
    const len = dy[2] - dy[1];
    const n = mode === 'tile' ? tileCount(len, srcMidH, k, max) : 1;
    for (let i = 0; i < n; i++) quad(x0, dy[1] + (len * i) / n, x1, dy[1] + (len * (i + 1)) / n, u0, sy[1], u1, sy[2]);
  };
  // Corners.
  quad(dx[0], dy[0], dx[1], dy[1], sx[0], sy[0], sx[1], sy[1]);
  quad(dx[2], dy[0], dx[3], dy[1], sx[2], sy[0], sx[3], sy[1]);
  quad(dx[2], dy[2], dx[3], dy[3], sx[2], sy[2], sx[3], sy[3]);
  quad(dx[0], dy[2], dx[1], dy[3], sx[0], sy[2], sx[1], sy[3]);
  // Edges: the scale across the edge is the margin's (dest / source thickness).
  const kTop = patch.top > 0 ? m.top / patch.top : 1;
  const kBottom = patch.bottom > 0 ? m.bottom / patch.bottom : 1;
  const kLeft = patch.left > 0 ? m.left / patch.left : 1;
  const kRight = patch.right > 0 ? m.right / patch.right : 1;
  runX(dy[0], dy[1], sy[0], sy[1], kTop, edges);
  runX(dy[2], dy[3], sy[2], sy[3], kBottom, edges);
  runY(dx[0], dx[1], sx[0], sx[1], kLeft, edges);
  runY(dx[2], dx[3], sx[2], sx[3], kRight, edges);
  // Centre.
  if (centre === 'stretch') quad(dx[1], dy[1], dx[2], dy[2], sx[1], sy[1], sx[2], sy[2]);
  else if (centre === 'tile') {
    const k = (kTop + kBottom + kLeft + kRight) / 4;
    const nx = tileCount(dx[2] - dx[1], srcMidW, k, max);
    const ny = tileCount(dy[2] - dy[1], srcMidH, k, max);
    const cw = (dx[2] - dx[1]) / nx;
    const ch = (dy[2] - dy[1]) / ny;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) quad(dx[1] + i * cw, dy[1] + j * ch, dx[1] + (i + 1) * cw, dy[1] + (j + 1) * ch, sx[1], sy[1], sx[2], sy[2]);
  }
  return { positions: new Float32Array(pos), uvs: new Float32Array(uv), indices: new Uint32Array(idx), quads: idx.length / 6 };
}

/** '#rrggbb' -> 0xRRGGBB (box / frame / compass tint). */
export function tintNumber(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  return m ? parseInt(m[1], 16) : 0xffffff;
}
