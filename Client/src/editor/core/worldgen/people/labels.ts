/** Plan 12 S6 (R1, R2): labels placed for you. Territory names run along the territory's long axis on
 * a gentle Catmull-Rom curve through its midline, kept upright and sized by area; point names try
 * eight spots round their marker and take the first free one, most important first - a label with no
 * room is dropped ("labels that make room"). Pure. */
import type { Grid } from './grid';
import { principalAxis, type TracedShape } from './trace';
import type { PeopleLabelKind, PlacedLabel } from './types';

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const CHAR_W = 0.55;

export function textWidth(text: string, size: number, letterSpacing = 0): number {
  const n = text.length;
  return size * (CHAR_W * n + letterSpacing * Math.max(0, n - 1));
}

/** The box a placed label covers (approximate: the curve's points padded by the em size). */
export function labelBox(l: PlacedLabel): Box {
  if (l.spline && l.spline.length >= 4) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let k = 0; k + 1 < l.spline.length; k += 2) {
      const x = l.x + l.spline[k];
      const y = l.y + l.spline[k + 1];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    const p = l.size * 0.6;
    return { x0: x0 - p, y0: y0 - p, x1: x1 + p, y1: y1 + p };
  }
  const w = textWidth(l.text, l.size, l.letterSpacing ?? 0);
  return { x0: l.x - w / 2, y0: l.y - l.size / 2, x1: l.x + w / 2, y1: l.y + l.size / 2 };
}

export const boxesOverlap = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** A curved territory name, or null when the piece is too small to carry one. */
export function territoryLabel(g: Grid, kind: PeopleLabelKind, ref: string, text: string, shape: TracedShape, canvasW: number, tier: number): PlacedLabel | null {
  if (shape.main.length < 3) return null;
  const ax = principalAxis(g, shape.main, shape.cx, shape.cy);
  const extent = ax.tMax - ax.tMin;
  const L = 0.6 * extent;
  if (L <= 0) return null;
  const pxArea = shape.main.length * g.sx * g.sy;
  const k = kind === 'kingdom' ? 1 : kind === 'province' ? 0.55 : 0.8;
  const lo = (canvasW / 320) * k;
  const hi = (canvasW / 40) * k;
  let size = Math.max(lo, Math.min(hi, 0.09 * Math.sqrt(pxArea) * k));
  let ls = kind === 'culture' ? 0.4 : kind === 'kingdom' ? (size > canvasW / 120 ? 0.3 : 0.15) : 0.12;
  const fit = L / Math.max(1, CHAR_W * text.length + ls * Math.max(0, text.length - 1));
  if (size > fit) size = Math.max(lo * 0.7, fit);
  if (size < lo * 0.7) return null;
  if (size < canvasW / 200) ls = Math.min(ls, 0.12);

  // the text's centre at the pole, slid to stay inside the extent
  let t0 = 0;
  if (t0 - L / 2 < ax.tMin) t0 = ax.tMin + L / 2;
  if (t0 + L / 2 > ax.tMax) t0 = ax.tMax - L / 2;
  const px = -ax.ay;
  const py = ax.ax;
  const offs = new Float64Array(5);
  const cnt = new Float64Array(5);
  const bin = L / 8;
  for (const c of shape.main) {
    const x = ((c % g.w) + 0.5) * g.sx - shape.cx;
    const y = (((c / g.w) | 0) + 0.5) * g.sy - shape.cy;
    const t = x * ax.ax + y * ax.ay;
    const o = x * px + y * py;
    for (let j = 0; j < 5; j++) {
      const tj = t0 - L / 2 + (j * L) / 4;
      if (Math.abs(t - tj) < bin) {
        offs[j] += o;
        cnt[j]++;
      }
    }
  }
  for (let j = 0; j < 5; j++) offs[j] = cnt[j] ? offs[j] / cnt[j] : 0;
  const mid = offs[2];
  const spline: number[] = [];
  for (let j = 0; j < 5; j++) {
    let o = (offs[j] - mid) * 0.6;
    const lim = L * 0.12;
    if (o > lim) o = lim;
    else if (o < -lim) o = -lim;
    const dt = (j * L) / 4 - L / 2;
    spline.push(Math.round((dt * ax.ax + o * px) * 100) / 100, Math.round((dt * ax.ay + o * py) * 100) / 100);
  }
  return {
    kind,
    ref,
    text,
    x: Math.round((shape.cx + t0 * ax.ax + mid * px) * 100) / 100,
    y: Math.round((shape.cy + t0 * ax.ay + mid * py) * 100) / 100,
    size: Math.round(size * 100) / 100,
    spline,
    letterSpacing: ls,
    tier,
  };
}

/** Point label sizes at an 8192-wide canvas. */
const POINT_SIZE: Partial<Record<PeopleLabelKind, number>> = { capital: 30, city: 24, town: 18, village: 14, stronghold: 15 };
const LANDMARK_SIZE = [22, 22, 19, 16, 14, 12];

export function pointSize(kind: PeopleLabelKind, tier: number, canvasW: number): number {
  const base = kind === 'landmark' ? LANDMARK_SIZE[Math.max(1, Math.min(5, tier))] : (POINT_SIZE[kind] ?? 16);
  return Math.max(2, Math.round(base * (canvasW / 8192) * 100) / 100);
}

export interface PointRequest {
  kind: PeopleLabelKind;
  ref: string;
  text: string;
  tier: number;
  x: number;
  y: number;
  /** Order within a tier (lower first). */
  prio: number;
}

const KIND_ORDER: Record<PeopleLabelKind, number> = { kingdom: 0, capital: 1, city: 2, province: 3, town: 4, stronghold: 5, landmark: 6, village: 7, culture: 8 };

/** Place territory labels (fixed spots) and point labels (eight candidate spots) without overlaps. */
export function placeLabels(territories: PlacedLabel[], points: PointRequest[], canvasW: number): PlacedLabel[] {
  type Item = { tier: number; kind: PeopleLabelKind; prio: number; ref: string; t?: PlacedLabel; p?: PointRequest };
  const items: Item[] = [
    ...territories.map((t) => ({ tier: t.tier, kind: t.kind, prio: 0, ref: t.ref, t })),
    ...points.map((p) => ({ tier: p.tier, kind: p.kind, prio: p.prio, ref: p.ref, p })),
  ];
  items.sort((a, b) => a.tier - b.tier || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.prio - b.prio || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  // markers are obstacles for point names
  const markers: Box[] = points.map((p) => {
    const r = pointSize(p.kind, p.tier, canvasW) * 0.3;
    return { x0: p.x - r, y0: p.y - r, x1: p.x + r, y1: p.y + r };
  });
  const placed: Box[] = [];
  const out: PlacedLabel[] = [];
  const free = (b: Box, self: number): boolean => {
    for (const o of placed) if (boxesOverlap(b, o)) return false;
    if (self >= -1)
      for (let k = 0; k < markers.length; k++) if (k !== self && boxesOverlap(b, markers[k])) return false;
    return true;
  };
  const index = new Map<PointRequest, number>();
  points.forEach((p, k) => index.set(p, k));
  for (const it of items) {
    if (it.t) {
      const b = labelBox(it.t);
      if (!free(b, -2)) continue;
      placed.push(b);
      out.push(it.t);
      continue;
    }
    const p = it.p as PointRequest;
    const size = pointSize(p.kind, p.tier, canvasW);
    const wd = textWidth(p.text, size);
    const gap = size * 0.55;
    const hx = wd / 2;
    const hy = size / 2;
    const spots: Array<[number, number]> = [
      [p.x + gap + hx, p.y],
      [p.x - gap - hx, p.y],
      [p.x, p.y - gap - hy],
      [p.x, p.y + gap + hy],
      [p.x + gap * 0.7 + hx, p.y - gap * 0.7 - hy],
      [p.x - gap * 0.7 - hx, p.y - gap * 0.7 - hy],
      [p.x + gap * 0.7 + hx, p.y + gap * 0.7 + hy],
      [p.x - gap * 0.7 - hx, p.y + gap * 0.7 + hy],
    ];
    const self = index.get(p) ?? -1;
    for (const [x, y] of spots) {
      const b = { x0: x - hx, y0: y - hy, x1: x + hx, y1: y + hy };
      if (!free(b, self)) continue;
      placed.push(b);
      out.push({ kind: p.kind, ref: p.ref, text: p.text, x, y, size, tier: p.tier });
      break;
    }
  }
  return out;
}
