/** Pure logic behind the Play page's session bar (SessionBar.tsx): the in-game clock, the
 * weather roll, the timer and which note is "last session" for the recap. Kept free of React
 * and storage so it is unit-tested (sessionClock.test.ts). */

export const MINUTES_PER_DAY = 24 * 60;

/** Where a fresh campaign's clock starts: day 1, 08:00. */
export const DEFAULT_CLOCK_MINUTES = 8 * 60;

export const DEFAULT_TIMER_MINUTES = 10;
export const TIMER_PRESETS_MINUTES = [1, 5, 10, 30, 60] as const;

/** One campaign's session-bar state, as persisted. */
export interface SessionBarRecord {
  /** In-game minutes since day 1, 00:00. */
  clockMinutes: number;
  /** The last weather roll's text, or null before the first. */
  weather: string | null;
  /** The absolute world day (table state) the DMG roll was made for: it overrides that day's
   * weather only and is ignored once the date moves. Null = a legacy roll, never shown as today's. */
  weatherDay: number | null;
  /** Wall-clock ms the running timer ends at, or null when no timer runs. */
  timerEndsAt: number | null;
  /** The timer's length, remembered so one click restarts it. */
  timerMinutes: number;
}

export const DEFAULT_SESSION_BAR_RECORD: SessionBarRecord = {
  clockMinutes: DEFAULT_CLOCK_MINUTES,
  weather: null,
  weatherDay: null,
  timerEndsAt: null,
  timerMinutes: DEFAULT_TIMER_MINUTES,
};

const isFiniteNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Fills in or repairs a persisted record, whatever shape it arrives in - an older version, a
 * hand edit, or nothing. Never throws, never returns a field the bar cannot render. */
export function normalizeSessionBarRecord(raw: unknown): SessionBarRecord {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SESSION_BAR_RECORD };
  const r = raw as Record<string, unknown>;
  return {
    clockMinutes: isFiniteNumber(r.clockMinutes) && r.clockMinutes >= 0 ? Math.floor(r.clockMinutes) : DEFAULT_CLOCK_MINUTES,
    weather: typeof r.weather === 'string' && r.weather.trim() ? r.weather : null,
    weatherDay: isFiniteNumber(r.weatherDay) ? Math.floor(r.weatherDay) : null,
    timerEndsAt: isFiniteNumber(r.timerEndsAt) ? r.timerEndsAt : null,
    timerMinutes: isFiniteNumber(r.timerMinutes) && r.timerMinutes > 0 && r.timerMinutes <= 24 * 60 ? r.timerMinutes : DEFAULT_TIMER_MINUTES,
  };
}

/** Moves the clock by `delta` minutes; it never runs back past day 1, 00:00. */
export function advanceClock(minutes: number, delta: number): number {
  return Math.max(0, Math.floor(minutes + delta));
}

/** The next `hour`:00 strictly after `minutes` - "skip to dawn" lands on tomorrow's dawn when
 * it is already past today's. */
export function nextTimeOfDay(minutes: number, hour: number): number {
  const day = Math.floor(minutes / MINUTES_PER_DAY);
  const today = day * MINUTES_PER_DAY + hour * 60;
  return today > minutes ? today : today + MINUTES_PER_DAY;
}

export function periodOfDay(minuteOfDay: number): string {
  const h = minuteOfDay / 60;
  if (h < 5) return 'Night';
  if (h < 7) return 'Dawn';
  if (h < 12) return 'Morning';
  if (h < 14) return 'Midday';
  if (h < 18) return 'Afternoon';
  if (h < 21) return 'Evening';
  return 'Night';
}

export function formatClock(minutes: number): { day: number; time: string; period: string } {
  const day = Math.floor(minutes / MINUTES_PER_DAY) + 1;
  const ofDay = minutes % MINUTES_PER_DAY;
  const hh = String(Math.floor(ofDay / 60)).padStart(2, '0');
  const mm = String(ofDay % 60).padStart(2, '0');
  return { day, time: `${hh}:${mm}`, period: periodOfDay(ofDay) };
}

const d = (sides: number, rng: () => number) => 1 + Math.floor(rng() * sides);

/** The DMG's weather table (Dungeon Master's Guide, "Weather"): a d20 each for temperature,
 * wind and precipitation, read against the season the DM has in mind. `rng` returns [0, 1). */
export function rollWeather(rng: () => number = Math.random): string {
  const t = d(20, rng);
  const temperature =
    t <= 14 ? 'Normal for the season' : t <= 17 ? `${d(4, rng) * 10}°F colder than usual` : `${d(4, rng) * 10}°F hotter than usual`;
  const w = d(20, rng);
  const wind = w <= 12 ? 'no wind' : w <= 17 ? 'light wind' : 'strong wind';
  const p = d(20, rng);
  const precipitation = p <= 12 ? 'no rain or snow' : p <= 17 ? 'light rain or snow' : 'heavy rain or snow';
  return `${temperature} · ${wind} · ${precipitation}`;
}

/** "4:05" for a remaining time, "0:00" once it has run out. */
export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

interface NoteLike {
  id: string;
  kind: string | null;
  createdAt: number;
  updatedAt: number;
}

/** The recap's source: the session-prep note made most recently BEFORE the one being run, or,
 * when this is the first, the most recently edited other session note. Null when there is none. */
export function previousSessionNote<T extends NoteLike>(notes: T[], current: NoteLike): T | null {
  const others = notes.filter((n) => n.kind === 'session_prep' && n.id !== current.id);
  const earlier = others.filter((n) => n.createdAt < current.createdAt).sort((a, b) => b.createdAt - a.createdAt);
  if (earlier.length > 0) return earlier[0];
  return [...others].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}
