/** Plan 12 S10 R12 "Scale bar in days": a scale bar with `daysPace` set says how long its length
 * takes to travel at that pace - a caption under the bar ("≈ 3 days on foot (normal)") and, when
 * between 1 and 12 whole days fit, a small tick under the bar at each day. Pure.
 *
 * Needs a real scale: the map's units in km or mi, or - on a globe (equirect) map in other units -
 * a nominal Earth (40,030 km round, like the people engine's `peopleKmPerPx`). Feet / metres on a
 * flat map (battlemaps) have none, so the line is simply not drawn. */
import type { ScaleBarItem } from '../document/overlays';
import type { UnitName } from '../document/types';
import type { TravelPace } from '../../../types/tableTop';
import { isTravelPace, paceInfo } from '../../../utils/travelPaces';

const MI_KM = 1.609344;
const EARTH_ROUND_KM = 40030;
/** More whole days than this along the bar: caption only, no ticks. */
export const MAX_DAY_TICKS = 12;

export interface DaysContext {
  perPixel: number;
  unit: UnitName;
  canvasWidth?: number;
  equirect?: boolean;
}

/** How the caption names each pace. */
export const PACE_PHRASE: Record<TravelPace, string> = {
  slow: 'on foot (slow)',
  normal: 'on foot (normal)',
  fast: 'on foot (fast)',
  mounted: 'mounted',
  boat: 'by boat',
  airship: 'by airship',
};

/** A stored `daysPace`: a valid pace or nothing. */
export function normalizeDaysPace(v: unknown): TravelPace | undefined {
  return isTravelPace(v) ? v : undefined;
}

/** km per image px, or null when the map has no real scale. */
export function daysKmPerPx(ctx: DaysContext): number | null {
  if (ctx.perPixel > 0 && ctx.unit === 'km') return ctx.perPixel;
  if (ctx.perPixel > 0 && ctx.unit === 'mi') return ctx.perPixel * MI_KM;
  if (ctx.equirect && ctx.canvasWidth && ctx.canvasWidth > 0) return EARTH_ROUND_KM / ctx.canvasWidth;
  return null;
}

/** "3 days", "2.5 days", "1 day", "0.4 days", "12 days". */
export function formatDays(days: number): string {
  const r = days >= 10 ? Math.round(days) : Math.round(days * 10) / 10;
  const shown = r === 0 ? '< 0.1' : r.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return `${shown} ${r === 1 ? 'day' : 'days'}`;
}

export interface ScaleBarDays {
  pace: TravelPace;
  /** The bar's length in days at that pace. */
  days: number;
  /** "≈ 3 days on foot (normal)". */
  text: string;
  /** Day ticks as x offsets from the bar's left end, image px (empty when < 1 or > MAX_DAY_TICKS days). */
  ticks: number[];
}

export function scaleBarDays(item: Pick<ScaleBarItem, 'segments' | 'segmentUnits' | 'daysPace'>, ctx: DaysContext): ScaleBarDays | null {
  const pace = normalizeDaysPace(item.daysPace);
  if (!pace) return null;
  const kmPerPx = daysKmPerPx(ctx);
  const lengthPx = ctx.perPixel > 0 ? (item.segments * item.segmentUnits) / ctx.perPixel : 0; // = scaleBarLength (no import: scaleBar.ts imports this)
  if (!kmPerPx || !(lengthPx > 0)) return null;
  const days = (lengthPx * kmPerPx) / paceInfo(pace).kmPerDay;
  if (!Number.isFinite(days) || days <= 0) return null;
  const ticks: number[] = [];
  const whole = Math.floor(days + 1e-6);
  if (whole >= 1 && whole <= MAX_DAY_TICKS) {
    const dayPx = lengthPx / days;
    for (let k = 1; k <= whole; k++) ticks.push(Math.min(lengthPx, k * dayPx));
  }
  return { pace, days, text: `≈ ${formatDays(days)} ${PACE_PHRASE[pace]}`, ticks };
}
