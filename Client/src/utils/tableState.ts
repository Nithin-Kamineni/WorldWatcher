/** Plan 12 S10: the per-campaign table state (`campaigns.table_state`, types/tableTop.ts
 * `TableState`) read from whatever the server holds - a record an older client wrote, a hand
 * edit, or nothing. Never throws; drops what it cannot use rather than passing it on.
 *
 * Pure: the store (useTableTopStore) calls it on every read from the server, and journeys use
 * the small helpers below to move the party along the route. */
import { isTravelPace, DEFAULT_PACE } from './travelPaces';
import type { ClimateSample, Journey, PartyState, TableState, TravelDay, TravelPace, TravelPlan } from '../types/tableTop';

export const MINUTES_PER_DAY = 1440;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === 'string';

/** A flat [x0, y0, x1, y1, ...] list of finite numbers (an odd tail is dropped). */
export function normalizeFlatPoints(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const x = raw[i];
    const y = raw[i + 1];
    if (num(x) && num(y)) out.push(x, y);
  }
  return out;
}

export function normalizeClimate(raw: unknown): ClimateSample | null {
  if (!isObj(raw)) return null;
  const { janC, julC, janRainMm, julRainMm, latitude } = raw;
  if (!num(janC) || !num(julC) || !num(janRainMm) || !num(julRainMm) || !num(latitude)) return null;
  const source = raw.source === 'world' || raw.source === 'terrain' || raw.source === 'preset' ? raw.source : 'preset';
  return {
    janC,
    julC,
    janRainMm: Math.max(0, janRainMm),
    julRainMm: Math.max(0, julRainMm),
    latitude: Math.max(-90, Math.min(90, latitude)),
    elevationM: num(raw.elevationM) ? raw.elevationM : 0,
    biome: str(raw.biome) ? raw.biome : null,
    coastal: raw.coastal === true,
    source,
    ...(str(raw.label) ? { label: raw.label } : {}),
  };
}

export function normalizeParty(raw: unknown): PartyState | null {
  if (!isObj(raw) || !str(raw.projectId) || !raw.projectId || !num(raw.x) || !num(raw.y)) return null;
  const trail = normalizeFlatPoints(raw.trail);
  return {
    projectId: raw.projectId,
    x: raw.x,
    y: raw.y,
    trail: trail.length ? trail : [raw.x, raw.y],
    revealedPoints: num(raw.revealedPoints) && raw.revealedPoints >= 0 ? Math.floor(raw.revealedPoints) : 0,
    climate: normalizeClimate(raw.climate),
  };
}

function normalizePoint(raw: unknown): { x: number; y: number } | null {
  return isObj(raw) && num(raw.x) && num(raw.y) ? { x: raw.x, y: raw.y } : null;
}

function normalizeMix(raw: unknown): TravelDay['mix'] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((m): m is { terrain: TravelDay['mix'][number]['terrain']; share: number } => isObj(m) && str(m.terrain) && num(m.share)).map((m) => ({ terrain: m.terrain, share: m.share }));
}

function normalizeDay(raw: unknown, i: number): TravelDay | null {
  if (!isObj(raw)) return null;
  const from = normalizePoint(raw.from);
  const to = normalizePoint(raw.to);
  if (!from || !to) return null;
  return {
    index: num(raw.index) ? raw.index : i + 1,
    from,
    to,
    km: num(raw.km) ? raw.km : 0,
    mix: normalizeMix(raw.mix),
    text: str(raw.text) ? raw.text : '',
    danger: num(raw.danger) ? Math.max(0, Math.min(1, raw.danger)) : 0,
    encounter: raw.encounter === true,
    env: Array.isArray(raw.env) ? raw.env.filter(str) : [],
  };
}

export function normalizePlan(raw: unknown, pace: TravelPace): TravelPlan | null {
  if (!isObj(raw) || !Array.isArray(raw.dayList)) return null;
  const dayList = raw.dayList.map(normalizeDay).filter((d): d is TravelDay => !!d);
  if (!dayList.length) return null;
  return {
    pace: isTravelPace(raw.pace) ? raw.pace : pace,
    km: num(raw.km) ? raw.km : dayList.reduce((s, d) => s + d.km, 0),
    days: dayList.length,
    mix: normalizeMix(raw.mix),
    dayList,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter(str) : [],
    encounterCount: dayList.filter((d) => d.encounter).length,
    seed: num(raw.seed) ? raw.seed : 0,
  };
}

export function normalizeJourney(raw: unknown): Journey | null {
  if (!isObj(raw) || !str(raw.projectId) || !raw.projectId || !num(raw.startDay)) return null;
  const pace = isTravelPace(raw.pace) ? raw.pace : DEFAULT_PACE;
  const route = normalizeFlatPoints(raw.route);
  const plan = normalizePlan(raw.plan, pace);
  if (route.length < 4 || !plan) return null;
  const rolls: Record<number, string> = {};
  if (isObj(raw.rolls)) for (const [k, v] of Object.entries(raw.rolls)) if (str(v) && Number.isFinite(Number(k))) rolls[Number(k)] = v;
  return {
    projectId: raw.projectId,
    route,
    pace,
    startDay: Math.floor(raw.startDay),
    plan,
    rolls,
    ...(str(raw.fromName) ? { fromName: raw.fromName } : {}),
    ...(str(raw.toName) ? { toName: raw.toName } : {}),
  };
}

/** A small stable seed from a string (FNV-1a, 31 bits). */
export function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) & 0x7fffffff;
}

/** `defaultMinute` = where a fresh campaign starts (the calendar's default start day, 08:00);
 * `seedText` gives a fresh record its weather seed (the campaign id). */
export function normalizeTableState(raw: unknown, defaultMinute: number, seedText = ''): TableState {
  const r = isObj(raw) ? raw : {};
  let draftRoute: TableState['draftRoute'] = null;
  if (isObj(r.draftRoute) && str(r.draftRoute.projectId) && r.draftRoute.projectId) {
    draftRoute = { projectId: r.draftRoute.projectId, route: normalizeFlatPoints(r.draftRoute.route), pace: isTravelPace(r.draftRoute.pace) ? r.draftRoute.pace : DEFAULT_PACE };
  }
  return {
    version: 1,
    minute: num(r.minute) ? Math.floor(r.minute) : Math.floor(defaultMinute),
    party: normalizeParty(r.party),
    journey: normalizeJourney(r.journey),
    homeClimate: normalizeClimate(r.homeClimate),
    weatherSeed: num(r.weatherSeed) ? Math.floor(r.weatherSeed) : seedOf(seedText),
    draftRoute,
  };
}

/** The absolute day of a table-state minute. */
export const dayOfMinute = (minute: number) => Math.floor(minute / MINUTES_PER_DAY);

/** Which journey day is today (1-based, may be past the end), or null without a journey. */
export function journeyDayIndex(journey: Journey | null, today: number): number | null {
  if (!journey) return null;
  return today - journey.startDay + 1;
}

/** Where the party stands at the END of journey day `dayIndex` (1-based), and the trail points
 * walked that day (the route's vertices between the day's start and end, then the end itself). */
export function journeyDayEnd(journey: Journey, dayIndex: number): { x: number; y: number } | null {
  const d = journey.plan.dayList[Math.min(journey.plan.dayList.length, Math.max(1, dayIndex)) - 1];
  return d ? { ...d.to } : null;
}

/** The route's vertices strictly between two points along it, in order - the trail of one day.
 * Finds each point's nearest segment and returns the vertices between them, then `to`. */
export function routeBetween(route: number[], from: { x: number; y: number }, to: { x: number; y: number }): number[] {
  const seg = (p: { x: number; y: number }) => {
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i + 3 < route.length; i += 2) {
      const ax = route[i];
      const ay = route[i + 1];
      const dx = route[i + 2] - ax;
      const dy = route[i + 3] - ay;
      const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((p.x - ax) * dx + (p.y - ay) * dy) / l2));
      const d = Math.hypot(ax + t * dx - p.x, ay + t * dy - p.y);
      if (d < bestD - 1e-9) {
        bestD = d;
        best = i / 2;
      }
    }
    return best;
  };
  const a = seg(from);
  const b = seg(to);
  const out: number[] = [];
  for (let v = a + 1; v <= b; v++) out.push(route[v * 2], route[v * 2 + 1]);
  out.push(to.x, to.y);
  return out;
}
