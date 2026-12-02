/** Plan 12 S10 "At the table": the world's calendar and each campaign's table state (the date and
 * time, the party on the atlas, the journey under way, the home climate), shared by the Play
 * page's date bar and the Atlas page's travel planner. Server-backed (`worlds.calendar`,
 * `campaigns.table_state`), optimistic: every action writes the store at once and a debounced
 * PUT (~400 ms) follows; a window focus refetches whatever has no write pending.
 *
 * Migration: the Play page's clock used to be local only (usePlaySessionStore `clockMinutes`,
 * minutes since "day 1"). A campaign whose server state is null starts at the calendar's default
 * start day PLUS that local clock, so a running campaign keeps its time of day and day count. */
import { create } from 'zustand';
import * as api from '../api/resources/tableTop';
import { usePlaySessionStore, getSessionBarRecord } from './usePlaySessionStore';
import { DEFAULT_CALENDAR, defaultStartDay, normalizeCalendar } from '../utils/worldCalendar';
import { MINUTES_PER_DAY, dayOfMinute, normalizeTableState, routeBetween } from '../utils/tableState';
import { decodeTerrain, elevationAt, latitudeAt, terrainAt } from '../utils/travel';
import { climateFromTerrain } from '../utils/weather';
import type { ClimateSample, Journey, PartyState, TableState, TerrainGrid, TravelPace, WorldCalendar } from '../types/tableTop';

const PUT_DEBOUNCE_MS = 400;

export type LoadStatus = 'loading' | 'ready' | 'error';

interface TableTopStoreState {
  calendars: Record<string, WorldCalendar>;
  calendarStatus: Record<string, LoadStatus>;
  states: Record<string, TableState>;
  stateStatus: Record<string, LoadStatus>;
  /** campaignId -> worldId (the calendar a campaign's dates are read in). */
  worldOf: Record<string, string>;
  /** Terrain grids per atlas map, fetched once per page load. */
  terrain: Record<string, TerrainGrid | LoadStatus>;

  loadCalendar: (worldId: string, force?: boolean) => Promise<WorldCalendar>;
  loadTableState: (campaignId: string, worldId: string, force?: boolean) => Promise<TableState>;
  loadTerrain: (projectId: string) => Promise<TerrainGrid | null>;

  setCalendar: (worldId: string, calendar: WorldCalendar) => void;
  setMinute: (campaignId: string, minute: number) => void;
  advanceMinutes: (campaignId: string, delta: number) => void;
  /** Whole days, keeping the time of day. Forward while a journey runs = the journey's next day
   * (n times). Back never un-moves the party. */
  advanceDays: (campaignId: string, n: number) => void;
  setParty: (campaignId: string, party: PartyState | null) => void;
  /** Place / move the party token (climate refreshed from the map's terrain when it is loaded). */
  placeParty: (campaignId: string, projectId: string, x: number, y: number) => void;
  setJourney: (campaignId: string, journey: Journey | null) => void;
  setDraftRoute: (campaignId: string, draft: TableState['draftRoute']) => void;
  setHomeClimate: (campaignId: string, climate: ClimateSample | null) => void;
  /** The journey's next day: the party walks to today's end, the date moves on one day, and on
   * the last day the journey ends. */
  stepJourneyDay: (campaignId: string) => void;
  /** Skip to the end: the party at the destination, the date on the arrival day. */
  arrive: (campaignId: string) => void;
  /** The Atlas travel planner's "Set out": the journey starts and the draft route is cleared, in
   * ONE write (the date does not move - today is day 1). */
  setOut: (campaignId: string, journey: Journey) => void;
  /** Keep a rolled encounter's result on the running journey (by 1-based day index). */
  recordJourneyRoll: (campaignId: string, dayIndex: number, text: string) => void;
}

const timers = new Map<string, number>();

/** Climate at an image-px point of a terrain grid (the party's position). */
export function climateAtPoint(grid: TerrainGrid, x: number, y: number): ClimateSample | null {
  try {
    const cls = terrainAt(grid, x, y);
    const lat = latitudeAt(grid, y);
    const elev = elevationAt(grid, x, y);
    // "Coastal" = sea within ~2 cells.
    let coastal = false;
    const r = 2 * grid.cellPx;
    for (let dy = -r; dy <= r && !coastal; dy += grid.cellPx) for (let dx = -r; dx <= r && !coastal; dx += grid.cellPx) if (terrainAt(grid, x + dx, y + dy) === 'sea') coastal = true;
    return climateFromTerrain(cls, lat, elev, grid.world, coastal);
  } catch {
    return null;
  }
}

function seedMinute(cal: WorldCalendar, campaignId: string): number {
  const local = getSessionBarRecord(usePlaySessionStore.getState().byCampaignId, campaignId).clockMinutes;
  return defaultStartDay(cal) * MINUTES_PER_DAY + local;
}

export const useTableTopStore = create<TableTopStoreState>()((set, get) => {
  const putLater = (campaignId: string) => {
    const t = timers.get(campaignId);
    if (t) window.clearTimeout(t);
    timers.set(
      campaignId,
      window.setTimeout(() => {
        timers.delete(campaignId);
        const s = get().states[campaignId];
        if (s) api.putTableState(campaignId, s).catch((e: unknown) => console.warn('table state not saved', e));
      }, PUT_DEBOUNCE_MS),
    );
  };

  const calendarOf = (campaignId: string) => get().calendars[get().worldOf[campaignId] ?? ''] ?? DEFAULT_CALENDAR;

  /** Patch one campaign's state optimistically and schedule the PUT. */
  const patch = (campaignId: string, fn: (s: TableState) => Partial<TableState> | null) => {
    const cur = get().states[campaignId] ?? normalizeTableState(null, defaultStartDay(calendarOf(campaignId)) * MINUTES_PER_DAY + 8 * 60, campaignId);
    const next = fn(cur);
    if (!next) return;
    set((s) => ({ states: { ...s.states, [campaignId]: { ...cur, ...next } } }));
    putLater(campaignId);
  };

  const climateFor = (projectId: string, x: number, y: number, fallback: ClimateSample | null): ClimateSample | null => {
    const g = get().terrain[projectId];
    return typeof g === 'object' ? (climateAtPoint(g, x, y) ?? fallback) : fallback;
  };

  const stepOnce = (cur: TableState): Partial<TableState> | null => {
    const j = cur.journey;
    const party = cur.party;
    if (!j) return { minute: cur.minute + MINUTES_PER_DAY };
    const today = dayOfMinute(cur.minute);
    const idx = Math.max(1, today - j.startDay + 1);
    const day = j.plan.dayList[Math.min(idx, j.plan.dayList.length) - 1];
    const last = idx >= j.plan.dayList.length;
    const from = party && party.projectId === j.projectId ? { x: party.x, y: party.y } : day.from;
    const walked = routeBetween(j.route, from, day.to);
    const trail = party && party.projectId === j.projectId ? [...party.trail, ...walked] : [from.x, from.y, ...walked];
    return {
      minute: cur.minute + MINUTES_PER_DAY,
      party: {
        projectId: j.projectId,
        x: day.to.x,
        y: day.to.y,
        trail,
        revealedPoints: party?.projectId === j.projectId ? party.revealedPoints : 0,
        climate: climateFor(j.projectId, day.to.x, day.to.y, party?.climate ?? null),
      },
      journey: last ? null : j,
    };
  };

  return {
    calendars: {},
    calendarStatus: {},
    states: {},
    stateStatus: {},
    worldOf: {},
    terrain: {},

    loadCalendar: async (worldId, force = false) => {
      const st = get().calendarStatus[worldId];
      if (!force && st === 'ready') return get().calendars[worldId];
      if (!force && st === 'loading') return waitFor(() => get().calendarStatus[worldId] !== 'loading').then(() => get().calendars[worldId] ?? DEFAULT_CALENDAR);
      set((s) => ({ calendarStatus: { ...s.calendarStatus, [worldId]: 'loading' } }));
      try {
        const r = await api.getWorldCalendar(worldId);
        const cal = normalizeCalendar(r.calendar);
        set((s) => ({ calendars: { ...s.calendars, [worldId]: cal }, calendarStatus: { ...s.calendarStatus, [worldId]: 'ready' } }));
        return cal;
      } catch {
        const cal = get().calendars[worldId] ?? normalizeCalendar(null);
        set((s) => ({ calendars: { ...s.calendars, [worldId]: cal }, calendarStatus: { ...s.calendarStatus, [worldId]: 'error' } }));
        return cal;
      }
    },

    loadTableState: async (campaignId, worldId, force = false) => {
      set((s) => (s.worldOf[campaignId] === worldId ? s : { worldOf: { ...s.worldOf, [campaignId]: worldId } }));
      const st = get().stateStatus[campaignId];
      if (!force && (st === 'ready' || st === 'loading') && get().states[campaignId]) return get().states[campaignId];
      if (timers.has(campaignId)) return get().states[campaignId]; // our own write is on its way
      if (!get().states[campaignId]) set((s) => ({ stateStatus: { ...s.stateStatus, [campaignId]: 'loading' } }));
      const cal = await get().loadCalendar(worldId);
      try {
        const r = await api.getTableState(campaignId);
        if (timers.has(campaignId)) return get().states[campaignId];
        const fresh = r.state === null;
        const state = normalizeTableState(r.state, seedMinute(cal, campaignId), campaignId);
        set((s) => ({ states: { ...s.states, [campaignId]: state }, stateStatus: { ...s.stateStatus, [campaignId]: 'ready' } }));
        if (fresh) putLater(campaignId); // the migration: the seeded clock becomes the server's
        return state;
      } catch {
        // Offline / an older backend: run on a local default so the bar still works.
        const state = get().states[campaignId] ?? normalizeTableState(null, seedMinute(cal, campaignId), campaignId);
        set((s) => ({ states: { ...s.states, [campaignId]: state }, stateStatus: { ...s.stateStatus, [campaignId]: 'error' } }));
        return state;
      }
    },

    loadTerrain: async (projectId) => {
      const cur = get().terrain[projectId];
      if (typeof cur === 'object') return cur;
      if (cur === 'loading') {
        await waitFor(() => get().terrain[projectId] !== 'loading');
        const g = get().terrain[projectId];
        return typeof g === 'object' ? g : null;
      }
      set((s) => ({ terrain: { ...s.terrain, [projectId]: 'loading' } }));
      try {
        const grid = decodeTerrain(await api.getAtlasTerrain(projectId));
        set((s) => ({ terrain: { ...s.terrain, [projectId]: grid } }));
        return grid;
      } catch {
        set((s) => ({ terrain: { ...s.terrain, [projectId]: 'error' } }));
        return null;
      }
    },

    setCalendar: (worldId, calendar) => {
      const cal = normalizeCalendar(calendar);
      set((s) => ({ calendars: { ...s.calendars, [worldId]: cal } }));
      const key = `calendar:${worldId}`;
      const t = timers.get(key);
      if (t) window.clearTimeout(t);
      timers.set(
        key,
        window.setTimeout(() => {
          timers.delete(key);
          api.putWorldCalendar(worldId, get().calendars[worldId]).catch((e: unknown) => console.warn('calendar not saved', e));
        }, PUT_DEBOUNCE_MS),
      );
    },

    setMinute: (campaignId, minute) => patch(campaignId, () => ({ minute: Math.floor(minute) })),
    advanceMinutes: (campaignId, delta) => patch(campaignId, (s) => ({ minute: Math.floor(s.minute + delta) })),
    advanceDays: (campaignId, n) => {
      if (n > 0 && get().states[campaignId]?.journey) {
        for (let i = 0; i < n; i++) get().stepJourneyDay(campaignId);
        return;
      }
      patch(campaignId, (s) => ({ minute: s.minute + Math.trunc(n) * MINUTES_PER_DAY }));
    },
    setParty: (campaignId, party) => patch(campaignId, () => ({ party })),
    placeParty: (campaignId, projectId, x, y) =>
      patch(campaignId, (s) => {
        const same = s.party?.projectId === projectId;
        return {
          party: {
            projectId,
            x,
            y,
            // Placing by hand starts a new trail (it is a jump, not a walk).
            trail: [x, y],
            revealedPoints: same ? Math.min(s.party!.revealedPoints, 1) : 0,
            climate: climateFor(projectId, x, y, same ? (s.party?.climate ?? null) : null),
          },
        };
      }),
    setJourney: (campaignId, journey) => patch(campaignId, () => ({ journey })),
    setDraftRoute: (campaignId, draftRoute) => patch(campaignId, () => ({ draftRoute })),
    setHomeClimate: (campaignId, homeClimate) => patch(campaignId, () => ({ homeClimate })),
    stepJourneyDay: (campaignId) => patch(campaignId, stepOnce),
    arrive: (campaignId) =>
      patch(campaignId, (cur) => {
        const j = cur.journey;
        if (!j) return null;
        const end = j.plan.dayList[j.plan.dayList.length - 1].to;
        const party = cur.party?.projectId === j.projectId ? cur.party : null;
        const from = party ? { x: party.x, y: party.y } : j.plan.dayList[0].from;
        const trail = [...(party?.trail ?? [from.x, from.y]), ...routeBetween(j.route, from, end)];
        const arrivalDay = j.startDay + j.plan.dayList.length;
        const today = dayOfMinute(cur.minute);
        return {
          minute: cur.minute + Math.max(0, arrivalDay - today) * MINUTES_PER_DAY,
          party: { projectId: j.projectId, x: end.x, y: end.y, trail, revealedPoints: party?.revealedPoints ?? 0, climate: climateFor(j.projectId, end.x, end.y, party?.climate ?? null) },
          journey: null,
        };
      }),
    setOut: (campaignId, journey) => patch(campaignId, () => ({ journey, draftRoute: null })),
    recordJourneyRoll: (campaignId, dayIndex, text) =>
      patch(campaignId, (cur) => (cur.journey ? { journey: { ...cur.journey, rolls: { ...cur.journey.rolls, [dayIndex]: text } } } : null)),
  };
});

function waitFor(cond: () => boolean, ms = 10_000): Promise<void> {
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => (cond() || Date.now() - start > ms ? resolve() : window.setTimeout(tick, 50));
    tick();
  });
}

// Refetch on window focus (another tab, the other page, a second screen may have moved the date).
// A campaign with a write pending keeps its local state - ours is newer.
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    const s = useTableTopStore.getState();
    for (const worldId of Object.keys(s.calendars)) if (!timers.has(`calendar:${worldId}`)) void s.loadCalendar(worldId, true);
    for (const [campaignId, worldId] of Object.entries(s.worldOf)) if (!timers.has(campaignId)) void s.loadTableState(campaignId, worldId, true);
  });
}

/** The selectors the bar and the planner share. */
export const selectTableState = (campaignId: string | null | undefined) => (s: TableTopStoreState) => (campaignId ? (s.states[campaignId] ?? null) : null);
export const selectCalendar = (worldId: string | null | undefined) => (s: TableTopStoreState) => (worldId ? (s.calendars[worldId] ?? DEFAULT_CALENDAR) : DEFAULT_CALENDAR);
export type { TravelPace };
