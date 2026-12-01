/** Custom brushes (Phase 9): an uploaded tip PNG (an editor asset of kind 'brush', the global
 * custom library) with spacing, scatter and rotation jitter, used by the land, colour and texture
 * brushes in place of their round tip. The tip shape is engine/dabTip.ts; this is which brush is
 * active and how each dab is jittered.
 *
 * Jitter is an integer hash of the dab's WORLD position (rounded to 1/4 px) and the brush, never
 * Math.random, so the same samples give the same bytes (journal replay stays exact).
 *
 * The active brush is UI state (one per editor, WeakMap - like objectSelection.ts): not in the
 * document, not undoable. Pure. `customBrush.test.ts`. */
import type { DabTip } from '../../../engine/dabTip';

export interface CustomBrush {
  /** The editor asset id. */
  id: string;
  name: string;
  /** Gap between dabs as a fraction of the brush DIAMETER (WD / Photoshop convention). */
  spacing: number;
  /** Each dab pushed sideways by up to this fraction of the radius. */
  scatter: number;
  /** Each dab turned by up to this fraction of a full turn. */
  rotationJitter: number;
  thumbUrl?: string;
  imageUrl?: string;
}

export interface ActiveBrush {
  brush: CustomBrush;
  tip: DabTip;
}

/** The tools whose round tip a custom brush replaces (the picker offers it only for these, and
 * only these draw the tip-shaped cursor, W14). */
export const CUSTOM_TIP_TOOLS: ReadonlySet<string> = new Set(['landBrush', 'landEraser', 'colourBrush', 'colourEraser', 'textureBrush', 'textureEraser']);

const active = new WeakMap<object, ActiveBrush>();
const listeners = new Set<() => void>();

export function activeCustomBrush(editor: object): ActiveBrush | null {
  return active.get(editor) ?? null;
}

export function setActiveCustomBrush(editor: object, value: ActiveBrush | null): void {
  if (value) active.set(editor, value);
  else active.delete(editor);
  for (const l of listeners) l();
}

export function subscribeCustomBrush(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function clampBrushParams(p: { spacing?: number; scatter?: number; rotationJitter?: number }): { spacing: number; scatter: number; rotationJitter: number } {
  const c = (v: unknown, lo: number, hi: number, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return { spacing: c(p.spacing, 0.02, 4, 0.25), scatter: c(p.scatter, 0, 4, 0), rotationJitter: c(p.rotationJitter, 0, 1, 0) };
}

/** StrokeSampler spacing (a fraction of the RADIUS) for the active brush, else `fallback`. */
export function brushSpacing(editor: object, fallback: number): number {
  const a = active.get(editor);
  return a ? Math.max(0.02, a.brush.spacing * 2) : fallback;
}

function hash32(a: number, b: number, c: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b ^ 0xc2b2ae35, 0x27d4eb2f) ^ Math.imul(c, 0x165667b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

function seedOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export interface DabJitter {
  /** World px offset. */
  dx: number;
  dy: number;
  /** Radians. */
  angle: number;
  cos: number;
  sin: number;
}

/** The jitter of the dab at world (x, y), radius r. */
export function brushJitter(brush: Pick<CustomBrush, 'id' | 'scatter' | 'rotationJitter'>, x: number, y: number, r: number): DabJitter {
  const qx = Math.round(x * 4);
  const qy = Math.round(y * 4);
  const s = seedOf(brush.id);
  const u = (n: number) => hash32(qx, qy, s + n) / 4294967296; // 0..1
  const dist = brush.scatter > 0 ? brush.scatter * r * Math.sqrt(u(1)) : 0;
  const dir = u(2) * Math.PI * 2;
  const angle = brush.rotationJitter > 0 ? (u(3) * 2 - 1) * Math.PI * brush.rotationJitter : 0;
  return { dx: dist ? Math.cos(dir) * dist : 0, dy: dist ? Math.sin(dir) * dist : 0, angle, cos: Math.cos(angle), sin: Math.sin(angle) };
}

/** What a stamper needs for one dab of the active brush: tip, rotation and offset (null = the
 * round tip). */
export function customDab(editor: object, x: number, y: number, r: number): { tip: DabTip; cos: number; sin: number; x: number; y: number } | null {
  const a = active.get(editor);
  if (!a) return null;
  const j = brushJitter(a.brush, x, y, r);
  return { tip: a.tip, cos: j.cos, sin: j.sin, x: x + j.dx, y: y + j.dy };
}
