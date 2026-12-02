/** Plan 12 S10 "At the table": the pure half of the Play page's date bar and weather chip
 * (DateControl.tsx, WeatherControl.tsx). No React, no stores - `dateBar.test.ts`. */
import type { AbsDay, ClimateSample, Journey, TableState, WorldCalendar } from '../../../types/tableTop';
import { seasonOf } from '../../../utils/worldCalendar';
import { climatePreset } from '../../../utils/weather';
import { MINUTES_PER_DAY, dayOfMinute } from '../../../utils/tableState';
import { periodOfDay } from '../sessionClock';

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** The server minute a campaign with no table state starts on: the calendar's default start day
 * plus the old local clock (minutes since "day 1, 00:00"), so its day count and time of day carry
 * over. Mirrors the store's own seeding. */
export function seededMinute(startDay: AbsDay, localClockMinutes: number): number {
  const local = Number.isFinite(localClockMinutes) && localClockMinutes > 0 ? Math.floor(localClockMinutes) : 0;
  return Math.floor(startDay) * MINUTES_PER_DAY + local;
}

export const minuteOfDay = (minute: number) => mod(Math.floor(minute), MINUTES_PER_DAY);

/** "08:00" and "Morning" for any table minute (negative = before the epoch). */
export function timeOfMinute(minute: number): { time: string; period: string } {
  const m = minuteOfDay(minute);
  return { time: `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`, period: periodOfDay(m) };
}

/** The minute of `absDay` at the same time of day as `minute`. */
export function withDay(minute: number, absDay: AbsDay): number {
  return Math.floor(absDay) * MINUTES_PER_DAY + minuteOfDay(minute);
}

/** The next `hour`:00 strictly after `minute` (works before the epoch too). */
export function nextHour(minute: number, hour: number): number {
  const today = dayOfMinute(minute) * MINUTES_PER_DAY + hour * 60;
  return today > minute ? today : today + MINUTES_PER_DAY;
}

/** The latitude the season is read at: the party's climate, else the home climate, else 45 N. */
export function seasonLatitude(state: Pick<TableState, 'party' | 'homeClimate'> | null): number {
  const lat = state?.party?.climate?.latitude ?? state?.homeClimate?.latitude;
  return typeof lat === 'number' && Number.isFinite(lat) ? lat : 45;
}

/** "day 3 of the journey" while a journey runs (clamped to its planned days), else null. */
export function journeyDayText(journey: Journey | null, today: AbsDay): string | null {
  if (!journey) return null;
  const total = Math.max(1, journey.plan.dayList.length);
  const n = Math.min(total, Math.max(1, Math.floor(today) - journey.startDay + 1));
  return `day ${n} of the journey`;
}

/** The date bar's subtitle: "Late summer · day 3 of the journey". */
export function dateBarSubtitle(cal: WorldCalendar, state: Pick<TableState, 'minute' | 'party' | 'homeClimate' | 'journey'>): string {
  const today = dayOfMinute(state.minute);
  const season = seasonOf(cal, today, seasonLatitude(state)).label;
  const journey = journeyDayText(state.journey, today);
  return journey ? `${season} · ${journey}` : season;
}

export type ClimateSource = 'party' | 'home' | 'default';

/** The climate the weather uses and where it came from. */
export function weatherClimate(state: Pick<TableState, 'party' | 'homeClimate'> | null): { climate: ClimateSample; source: ClimateSource } {
  if (state?.party?.climate) return { climate: state.party.climate, source: 'party' };
  if (state?.homeClimate) return { climate: state.homeClimate, source: 'home' };
  return { climate: climatePreset('temperate'), source: 'default' };
}

/** "Climate: Temperate (from the party's position)". */
export function climateCaption(climate: ClimateSample, source: ClimateSource): string {
  const label = climate.label || (climate.biome ? climate.biome[0].toUpperCase() + climate.biome.slice(1) : 'Local');
  const from = source === 'party' ? "from the party's position" : source === 'home' ? 'home climate' : 'default home climate';
  return `Climate: ${label} (${from})`;
}

/** Today's DMG override text, or null when there is none for today (a roll from another day is
 * ignored once the date has moved). */
export function weatherOverrideFor(record: { weather: string | null; weatherDay: number | null }, today: AbsDay): string | null {
  return record.weather && record.weatherDay === Math.floor(today) ? record.weather : null;
}

/** Weekdays typed as one comma list -> clean names (empty = no week). */
export function parseWeekdays(text: string): string[] {
  return text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 20);
}

/** The lit part of a moon disc (24-unit viewBox) as an SVG path: the lit half-disc plus the
 * terminator ellipse. Waxing (phase < 0.5) is lit on the right, waning on the left; a crescent's
 * terminator bulges toward the lit side, a gibbous one away from it. */
export function moonLitPath(phase: number, illumination: number, r = 10, cx = 12, cy = 12): string {
  const rx = Math.abs(1 - 2 * illumination) * r;
  const waxing = phase < 0.5;
  const crescent = illumination < 0.5;
  const outer = waxing ? 1 : 0;
  const inner = waxing === crescent ? 0 : 1;
  const f = (n: number) => Math.round(n * 100) / 100;
  return `M${cx} ${cy - r} A${r} ${r} 0 0 ${outer} ${cx} ${cy + r} A${f(rx)} ${r} 0 0 ${inner} ${cx} ${cy - r}Z`;
}

/** The compass point as words: "west", "north-east". */
export function compassWords(p: string): string {
  const w: Record<string, string> = { N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west' };
  return w[p] ?? p;
}
