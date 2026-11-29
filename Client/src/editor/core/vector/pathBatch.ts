/** Batching paths for the GPU (Phase 5, Plan/04 §4.3: 500 paths at 60 fps). Pure; the Pixi side
 * is render/PathRenderer.ts.
 *
 * A layer's paths draw in `compareZ` order. Consecutive paths of the same style share a texture,
 * so they merge into ONE mesh (one draw call) - a "chunk". Chunk boundaries are CONTENT-DEFINED
 * (a chunk ends after a path whose id hashes to 0 mod CHUNK_SPREAD, on a style change, or at the
 * vertex cap), so adding, editing or removing one path changes only the chunk around it: the
 * renderer keeps every other chunk's mesh as it is. A chunk is identified by the identities of
 * its items (items are immutable), which is all the renderer compares.
 *
 * `pathStroke(item)` is cached per item identity like `pathGeometry`, so nothing is re-sampled or
 * re-triangulated unless the item changed. */
import type { PathItem, PathStyle } from '../document/vector';
import { fittedPeriod } from './dash';
import { pathGeometry } from './geometry';
import { buildStrokeMesh, type StrokeMesh } from './strokeMesh';

/** On average a chunk holds this many paths (content-defined, so it varies). */
export const CHUNK_SPREAD = 8;
/** A chunk never grows past this many vertices (one huge path still gets a chunk of its own). */
export const CHUNK_MAX_VERTICES = 65536;

export interface PathStroke extends StrokeMesh {
  /** The pattern period actually used, px (closed loops fit a whole number of repeats). */
  period: number;
}

const strokeCache = new WeakMap<PathItem, PathStroke>();

/** The triangle strip of one path, as drawn (wobble included). */
export function pathStroke(item: PathItem): PathStroke {
  let s = strokeCache.get(item);
  if (s) return s;
  const g = pathGeometry(item);
  const closed = !!item.closed;
  const m = buildStrokeMesh(g.line, g.cum, item.width / 2, closed);
  s = { ...m, period: fittedPeriod(item.style, item.width, g.length, closed) };
  strokeCache.set(item, s);
  return s;
}

/** FNV-1a of an id. */
export function idHash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return h >>> 0;
}

export interface PathChunk {
  style: PathStyle;
  items: PathItem[];
  vertices: number;
}

/** Split `sorted` (one layer, one side of the objects, already in draw order) into chunks. */
export function chunkPaths(sorted: readonly PathItem[]): PathChunk[] {
  const out: PathChunk[] = [];
  let cur: PathChunk | null = null;
  let closeAfter = false;
  for (const it of sorted) {
    const verts = pathStroke(it).positions.length >> 1;
    if (verts === 0) continue;
    if (!cur || closeAfter || cur.style !== it.style || cur.vertices + verts > CHUNK_MAX_VERTICES) {
      cur = { style: it.style, items: [], vertices: 0 };
      out.push(cur);
    }
    cur.items.push(it);
    cur.vertices += verts;
    closeAfter = idHash(it.id) % CHUNK_SPREAD === 0;
  }
  return out;
}

/** Same items, same order (by identity) - the chunk's mesh can be kept. */
export function sameChunk(a: readonly PathItem[], b: readonly PathItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export interface MergedStrokes {
  positions: Float32Array;
  /** u in pattern repeats (arc px / period), v 0..1 across. */
  uvs: Float32Array;
  /** Straight r, g, b (0..1) and opacity per vertex. */
  colours: Float32Array;
  indices: Uint32Array;
}

/** '#rrggbb' -> 0..1 channels. */
export function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return Number.isFinite(n) ? [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] : [0, 0, 0];
}

/** One mesh's buffers for a chunk's items, in order (later items draw over earlier ones). */
export function mergePathStrokes(items: readonly PathItem[]): MergedStrokes {
  let nv = 0;
  let ni = 0;
  for (const it of items) {
    const s = pathStroke(it);
    nv += s.positions.length >> 1;
    ni += s.indices.length;
  }
  const positions = new Float32Array(nv * 2);
  const uvs = new Float32Array(nv * 2);
  const colours = new Float32Array(nv * 4);
  const indices = new Uint32Array(ni);
  let v = 0;
  let k = 0;
  for (const it of items) {
    const s = pathStroke(it);
    const n = s.positions.length >> 1;
    positions.set(s.positions, v * 2);
    const inv = 1 / Math.max(1e-6, s.period);
    for (let i = 0; i < n; i++) {
      uvs[(v + i) * 2] = s.uvs[i * 2] * inv;
      uvs[(v + i) * 2 + 1] = s.uvs[i * 2 + 1];
    }
    const [r, g, b] = hexRgb(it.colour);
    const a = it.opacity ?? 1;
    for (let i = 0; i < n; i++) colours.set([r, g, b, a], (v + i) * 4);
    for (let i = 0; i < s.indices.length; i++) indices[k + i] = s.indices[i] + v;
    v += n;
    k += s.indices.length;
  }
  return { positions, uvs, colours, indices };
}
