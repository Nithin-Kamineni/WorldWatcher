/** Scale bar maths (Phase 6, WD scale.gd): `segments` alternating blocks of `segmentUnits` map
 * units each, so its length follows `doc.canvas.units.perPixel`; numbers above the ticks and the
 * unit name after the last number. The text is published as synthetic labels
 * (labels/extraLabels.ts) and drawn by the LabelRenderer with the MSDF fonts - this module only
 * says what and where. The bar's bounds include that text, measured with the label layout.
 * Pure; `overlayActions.test.ts`. */
import type { LabelItem } from '../document/labels';
import type { ScaleBarItem } from '../document/overlays';
import type { UnitName } from '../document/types';
import { labelLayout } from '../labels/layout';
import { scaleBarDays } from './scaleBarDays';
import type { AABB } from '../vector/geometry';

/** What the bar says when its own unit label is empty: the map's unit, spelled out. */
export const UNIT_NAMES: Record<UnitName, string> = { mi: 'Miles', km: 'Kilometres', ft: 'Feet', m: 'Metres' };

interface UnitContext {
  perPixel: number;
  unit: UnitName;
  /** R12 days line on globe maps without km / mi units. */
  canvasWidth?: number;
  equirect?: boolean;
}

/** R12: how far below the bar's bottom edge the day ticks reach (image px). */
export const dayTickLength = (item: Pick<ScaleBarItem, 'height'>) => item.height * 0.45;

export function scaleBarLength(item: Pick<ScaleBarItem, 'segments' | 'segmentUnits'>, perPixel: number): number {
  return perPixel > 0 ? (item.segments * item.segmentUnits) / perPixel : 0;
}

export function scaleBarUnitText(item: Pick<ScaleBarItem, 'unitLabel'>, ctx: Pick<UnitContext, 'unit'>): string {
  return item.unitLabel.trim() || UNIT_NAMES[ctx.unit] || ctx.unit;
}

/** 0, 2.5, 1,000 - up to two decimals, trailing zeros dropped, thousands separated. */
export function formatScaleNumber(v: number): string {
  const r = Math.round(v * 100) / 100;
  return r.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export interface ScaleBarParts {
  length: number;
  top: number;
  bottom: number;
  /** Block i spans [x0, x1]; colour index 0 / 1 alternating. */
  blocks: { x0: number; x1: number; colour: 0 | 1 }[];
  /** Tick x positions (block boundaries, both ends included). */
  ticks: number[];
}

export function scaleBarParts(item: ScaleBarItem, ctx: UnitContext): ScaleBarParts {
  const length = scaleBarLength(item, ctx.perPixel);
  const top = item.y - item.height / 2;
  const bottom = item.y + item.height / 2;
  const blocks: ScaleBarParts['blocks'] = [];
  const ticks: number[] = [item.x];
  const seg = length / item.segments;
  for (let i = 0; i < item.segments; i++) {
    blocks.push({ x0: item.x + i * seg, x1: item.x + (i + 1) * seg, colour: (i % 2) as 0 | 1 });
    ticks.push(item.x + (i + 1) * seg);
  }
  return { length, top, bottom, blocks, ticks };
}

function textLabel(item: ScaleBarItem, id: string, text: string, x: number, y: number): LabelItem {
  const l: LabelItem = { id, layer: item.layer, text, x, y, font: item.font, size: item.fontSize, colour: item.fontColour };
  if (item.outline) l.outline = item.outline;
  if (item.opacity !== undefined && item.opacity < 1) l.opacity = item.opacity;
  return l;
}

function textWidth(l: LabelItem): number {
  return labelLayout(l).lines[0]?.width ?? l.text.length * l.size * 0.55;
}

/** The numbers and the unit name as labels (ids `<bar id>:n<i>` / `<bar id>:unit`). */
export function scaleBarLabels(item: ScaleBarItem, ctx: UnitContext): LabelItem[] {
  const p = scaleBarParts(item, ctx);
  const gap = item.fontSize * 0.3;
  const rowY = p.top - item.lineWidth / 2 - gap - item.fontSize * 0.5;
  const out: LabelItem[] = [];
  const show = item.numbers === 'all' ? p.ticks.map((_, i) => i) : item.numbers === 'ends' ? [0, item.segments] : [];
  for (const i of show) out.push(textLabel(item, `${item.id}:n${i}`, formatScaleNumber(i * item.segmentUnits), p.ticks[i], rowY));
  const unit = scaleBarUnitText(item, ctx);
  if (unit) {
    const probe = textLabel(item, `${item.id}:unit`, unit, 0, 0);
    const w = textWidth(probe);
    const last = out.length && show[show.length - 1] === item.segments ? out[out.length - 1] : null;
    const left = last ? last.x + textWidth(last) / 2 + gap * 1.5 : item.x + p.length + item.lineWidth + gap * 1.5;
    out.push({ ...probe, x: left + w / 2, y: last ? rowY : item.y });
  }
  // Plan 12 S10 R12: "≈ 3 days on foot (normal)" centred under the bar (below the day ticks).
  const days = scaleBarDays(item, ctx);
  if (days) {
    const size = item.fontSize * 0.8;
    const below = p.bottom + item.lineWidth / 2 + (days.ticks.length ? dayTickLength(item) : 0) + gap + size * 0.5;
    out.push({ ...textLabel(item, `${item.id}:days`, days.text, item.x + p.length / 2, below), size });
  }
  return out;
}

/** Bar (with its outline) plus every label's drawn bounds. */
export function scaleBarBounds(item: ScaleBarItem, ctx: UnitContext): AABB {
  const p = scaleBarParts(item, ctx);
  const half = item.lineWidth / 2;
  const b: AABB = { minX: item.x - half, minY: p.top - half, maxX: item.x + p.length + half, maxY: p.bottom + half };
  for (const l of scaleBarLabels(item, ctx)) {
    const lb = labelLayout(l).bounds;
    b.minX = Math.min(b.minX, lb.minX);
    b.minY = Math.min(b.minY, lb.minY);
    b.maxX = Math.max(b.maxX, lb.maxX);
    b.maxY = Math.max(b.maxY, lb.maxY);
  }
  return b;
}
