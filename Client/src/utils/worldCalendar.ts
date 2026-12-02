/** Plan 12 S10 (F5 groundwork): the minimal world calendar - months, weekdays, moons, an era - and
 * the maths on it. Every date is ONE integer, the absolute day (`AbsDay`, day 0 = the 1st day of the
 * first month of `epochYear`), so events and timelines can key on it however the months are cut.
 * Pure; `worldCalendar.test.ts`. Contract: `types/tableTop.ts`. */
import type { AbsDay, CalendarMonth, CalendarMoon, MoonPhaseInfo, SeasonInfo, SeasonName, WorldCalendar, WorldDate } from '../types/tableTop';

/** An original calendar (no published setting's names): twelve 30-day months, the first deep
 * winter (northern midwinter on its 16th), "Highsun" at midsummer. */
export const DEFAULT_CALENDAR: WorldCalendar = {
  version: 1,
  months: [
    'Deepwinter', 'Thaw', 'Seedtide', 'Rainmoot', 'Greening', 'Bloomtide',
    'Highsun', 'Goldfield', 'Reaping', 'Leaffall', 'Mistmoot', 'Longnight',
  ].map((name) => ({ name, days: 30 })),
  weekdays: ['Firstday', 'Hearthday', 'Marketday', 'Midweek', 'Forgeday', 'Feastday', 'Restday'],
  era: '',
  epochYear: 1490,
  midwinterDay: 15,
  moons: [{ name: 'Moon', cycleDays: 29.53, fullAt: 14 }],
};

const EARTH_MONTHS: Array<[string, number]> = [
  ['January', 31], ['February', 28], ['March', 31], ['April', 30], ['May', 31], ['June', 30],
  ['July', 31], ['August', 31], ['September', 30], ['October', 31], ['November', 30], ['December', 31],
];

export interface CalendarPreset {
  id: string;
  label: string;
  description: string;
  calendar: WorldCalendar;
}

export const CALENDAR_PRESETS: readonly CalendarPreset[] = [
  { id: 'common', label: 'Common reckoning', description: 'Twelve months of 30 days, a seven-day week, one moon.', calendar: DEFAULT_CALENDAR },
  {
    id: 'earthlike',
    label: 'Earth-like',
    description: 'January to December, 365 days (no leap years), a seven-day week, one moon.',
    calendar: {
      version: 1,
      months: EARTH_MONTHS.map(([name, days]) => ({ name, days })),
      weekdays: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
      era: '',
      epochYear: 1490,
      midwinterDay: 354,
      moons: [{ name: 'Moon', cycleDays: 29.53, fullAt: 14 }],
    },
  },
  {
    id: 'simple',
    label: 'Simple',
    description: 'Twelve numbered months of 30 days, no week.',
    calendar: {
      version: 1,
      months: Array.from({ length: 12 }, (_, i) => ({ name: `Month ${i + 1}`, days: 30 })),
      weekdays: [],
      era: '',
      epochYear: 1490,
      midwinterDay: 15,
      moons: [{ name: 'Moon', cycleDays: 29.53, fullAt: 14 }],
    },
  },
];

const MAX_MONTHS = 24;
const MAX_MOONS = 12;
const MAX_WEEKDAYS = 20;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown, max = 40): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const mod = (a: number, n: number) => ((a % n) + n) % n;

function cloneCalendar(c: WorldCalendar): WorldCalendar {
  return { ...c, months: c.months.map((m) => ({ ...m })), weekdays: [...c.weekdays], moons: c.moons.map((m) => ({ ...m })) };
}

/** Repairs any shape into a usable calendar. Never throws. */
export function normalizeCalendar(raw: unknown): WorldCalendar {
  if (!raw || typeof raw !== 'object') return cloneCalendar(DEFAULT_CALENDAR);
  const r = raw as Record<string, unknown>;
  let months: CalendarMonth[] = [];
  if (Array.isArray(r.months)) {
    months = r.months
      .slice(0, MAX_MONTHS)
      .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
      .map((m, i) => ({
        name: str(m.name) || `Month ${i + 1}`,
        days: isNum(m.days) ? Math.min(400, Math.max(1, Math.round(m.days))) : 30,
      }));
  }
  if (!months.length) months = DEFAULT_CALENDAR.months.map((m) => ({ ...m }));
  const weekdays = Array.isArray(r.weekdays)
    ? r.weekdays.slice(0, MAX_WEEKDAYS).map((w, i) => str(w) || `Day ${i + 1}`)
    : [...DEFAULT_CALENDAR.weekdays];
  const len = months.reduce((s, m) => s + m.days, 0);
  const moons: CalendarMoon[] = Array.isArray(r.moons)
    ? r.moons
        .slice(0, MAX_MOONS)
        .filter((m): m is Record<string, unknown> => !!m && typeof m === 'object')
        .map((m, i) => {
          const moon: CalendarMoon = {
            name: str(m.name) || (i === 0 ? 'Moon' : `Moon ${i + 1}`),
            cycleDays: isNum(m.cycleDays) && m.cycleDays > 1 ? Math.min(10000, m.cycleDays) : 29.53,
            fullAt: isNum(m.fullAt) ? Math.round(m.fullAt) : 14,
          };
          const colour = str(m.colour, 32);
          if (colour) moon.colour = colour;
          return moon;
        })
    : DEFAULT_CALENDAR.moons.map((m) => ({ ...m }));
  return {
    version: 1,
    months,
    weekdays,
    era: str(r.era, 16),
    epochYear: isNum(r.epochYear) ? Math.round(r.epochYear) : DEFAULT_CALENDAR.epochYear,
    midwinterDay: isNum(r.midwinterDay) ? mod(Math.round(r.midwinterDay), len) : Math.min(DEFAULT_CALENDAR.midwinterDay, len - 1),
    moons,
  };
}

export function yearLength(cal: WorldCalendar): number {
  let n = 0;
  for (const m of cal.months) n += m.days;
  return Math.max(1, n);
}

export function addDays(day: AbsDay, n: number): AbsDay {
  return Math.floor(day) + Math.floor(n);
}

/** The date of an absolute day (negative days are years before `epochYear`). */
export function dateOf(cal: WorldCalendar, absDay: AbsDay): WorldDate {
  const d = Math.floor(absDay);
  const len = yearLength(cal);
  const yearOff = Math.floor(d / len);
  const dayOfYear = d - yearOff * len;
  let rest = dayOfYear;
  let month = 0;
  while (month < cal.months.length - 1 && rest >= cal.months[month].days) {
    rest -= cal.months[month].days;
    month++;
  }
  return {
    year: cal.epochYear + yearOff,
    month,
    day: rest + 1,
    dayOfYear,
    weekday: cal.weekdays.length ? mod(d, cal.weekdays.length) : null,
  };
}

/** The absolute day of a date; month and day are clamped into the calendar. */
export function dayOf(cal: WorldCalendar, date: { year: number; month: number; day: number }): AbsDay {
  const len = yearLength(cal);
  const month = Math.min(cal.months.length - 1, Math.max(0, Math.floor(date.month || 0)));
  const day = Math.min(cal.months[month].days, Math.max(1, Math.floor(date.day || 1)));
  let doy = day - 1;
  for (let i = 0; i < month; i++) doy += cal.months[i].days;
  return (Math.floor(date.year) - cal.epochYear) * len + doy;
}

/** "14 Highsun 1492" (+ " DR" when the calendar has an era; "Hearthday, 14 Highsun 1492" with
 * `weekday`). */
export function formatDate(cal: WorldCalendar, absDay: AbsDay, opts: { weekday?: boolean; era?: boolean } = {}): string {
  const d = dateOf(cal, absDay);
  let s = `${d.day} ${cal.months[d.month].name} ${d.year}`;
  if (opts.era !== false && cal.era) s += ` ${cal.era}`;
  if (opts.weekday && d.weekday !== null) s = `${cal.weekdays[d.weekday]}, ${s}`;
  return s;
}

const SEASONS: SeasonName[] = ['winter', 'spring', 'summer', 'autumn'];
const PHASES = ['early', 'mid', 'late'] as const;

/** The local season. Each season is the quarter of the year CENTRED on its solstice / equinox
 * (winter = the 1/8 of a year either side of midwinter); the southern hemisphere is half a year
 * out. */
export function seasonOf(cal: WorldCalendar, absDay: AbsDay, latitude = 45): SeasonInfo {
  const len = yearLength(cal);
  const doy = dateOf(cal, absDay).dayOfYear;
  const yearFraction = mod((doy - cal.midwinterDay) / len + (latitude < 0 ? 0.5 : 0), 1);
  const s = mod(yearFraction + 0.125, 1) * 4;
  const si = Math.min(3, Math.floor(s));
  const phase = PHASES[Math.min(2, Math.floor((s - si) * 3))];
  const season = SEASONS[si];
  const label = `${phase === 'mid' ? 'Mid' : phase === 'early' ? 'Early' : 'Late'}${phase === 'mid' ? '' : ' '}${season}`;
  return { season, phase, label, yearFraction };
}

const MOON_NAMES = ['New moon', 'Waxing crescent', 'First quarter', 'Waxing gibbous', 'Full moon', 'Waning gibbous', 'Last quarter', 'Waning crescent'];

export function moonPhase(moon: CalendarMoon, absDay: AbsDay): MoonPhaseInfo {
  const cycle = moon.cycleDays > 1 ? moon.cycleDays : 29.53;
  const phase = mod((absDay - moon.fullAt) / cycle + 0.5, 1);
  const illumination = (1 - Math.cos(2 * Math.PI * phase)) / 2;
  return { phase, name: MOON_NAMES[Math.floor(phase * 8 + 0.5) % 8], illumination };
}

const EXTRA_MOONS: Array<{ name: string; ratio: number; colour: string }> = [
  { name: 'Moon', ratio: 1, colour: '#e8e4d4' },
  { name: 'Ember', ratio: 0.37, colour: '#e0915a' },
  { name: 'Veil', ratio: 2.41, colour: '#a9b8d8' },
  { name: 'Thorn', ratio: 0.63, colour: '#b5c48a' },
  { name: 'Lantern', ratio: 1.73, colour: '#f2d27a' },
  { name: 'Wisp', ratio: 0.21, colour: '#d6d6f0' },
  { name: 'Hollow', ratio: 3.13, colour: '#8f8f9f' },
  { name: 'Shard', ratio: 0.88, colour: '#9fd6d0' },
  { name: 'Crown', ratio: 4.6, colour: '#d8b4e2' },
  { name: 'Mote', ratio: 0.13, colour: '#cfcfcf' },
  { name: 'Gloam', ratio: 1.29, colour: '#7f9cb5' },
  { name: 'Spindle', ratio: 6.2, colour: '#c9a98a' },
];

/** `n` moons with distinct names and periods (for the world engine's `moons` setting). */
export function moonsFromCount(n: number): CalendarMoon[] {
  const count = Math.max(0, Math.min(MAX_MOONS, Math.floor(isNum(n) ? n : 0)));
  return EXTRA_MOONS.slice(0, count).map((m, i) => {
    const cycleDays = Math.round(29.53 * m.ratio * 100) / 100;
    return { name: m.name, cycleDays, fullAt: (14 + i * 11) % Math.max(2, Math.floor(cycleDays)), colour: m.colour };
  });
}

/** A pleasant campaign start: the 1st of the first spring month (northern) of `epochYear + 2`. */
export function defaultStartDay(cal: WorldCalendar): AbsDay {
  let start = 0;
  let pick = 0;
  for (let i = 0; i < cal.months.length; i++) {
    const mid = start + cal.months[i].days / 2;
    if (seasonOf(cal, Math.floor(mid), 45).season === 'spring') {
      pick = i;
      break;
    }
    start += cal.months[i].days;
  }
  return dayOf(cal, { year: cal.epochYear + 2, month: pick, day: 1 });
}
