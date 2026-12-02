/** Plan 12 S10 (F1, F2): what the Atlas page's travel planner knows about one campaign - its
 * table state (date, party, journey, draft route), the world calendar, the terrain grid of the
 * map the route is on, and the plan worked out from them - plus the overlay the viewer draws.
 *
 * Shared by AtlasPage (map clicks, the overlay) and the lazy TravelPanel (the numbers and the day
 * list), so both read ONE plan. Light: utils/, store/ and types/ only, never the editor. */
import { useEffect, useMemo } from 'react';
import { selectCalendar, selectTableState, useTableTopStore } from '../../../store/useTableTopStore';
import { dayOfMinute, journeyDayIndex, routeBetween, seedOf } from '../../../utils/tableState';
import { planTravel } from '../../../utils/travel';
import { DEFAULT_PACE } from '../../../utils/travelPaces';
import type { Journey, TableState, TerrainGrid, TravelPace, TravelPlan, WorldCalendar } from '../../../types/tableTop';
import type { AtlasTravelOverlay } from '../render/TravelLayer';

/** What a map click does while the panel is open. */
export type TravelMode = 'idle' | 'place' | 'route';

export interface TravelModel {
  campaignId: string;
  state: TableState | null;
  calendar: WorldCalendar;
  /** Today's absolute day. */
  today: number;
  journey: Journey | null;
  draft: TableState['draftRoute'];
  /** The map the plan is on (the journey's, else the draft's, else the party's). */
  planProjectId: string | null;
  grid: TerrainGrid | null;
  gridStatus: 'none' | 'loading' | 'ready' | 'error';
  /** The journey's frozen plan while travelling, else the draft route's plan (null = no route). */
  plan: TravelPlan | null;
  pace: TravelPace;
  /** 1-based journey day of today, or null. */
  dayIndex: number | null;
}

/** The seed of a plan's encounter checks: the campaign + the day the journey starts. */
export const travelSeed = (campaignId: string, startDay: number) => seedOf(`${campaignId}:${startDay}`);

export function useTravelModel(worldId: string, campaignId: string | null): TravelModel | null {
  const loadTableState = useTableTopStore((s) => s.loadTableState);
  const loadTerrain = useTableTopStore((s) => s.loadTerrain);
  const state = useTableTopStore(selectTableState(campaignId));
  const calendar = useTableTopStore(selectCalendar(worldId));
  useEffect(() => {
    if (campaignId) void loadTableState(campaignId, worldId);
  }, [campaignId, worldId, loadTableState]);

  const journey = state?.journey ?? null;
  const draft = state?.draftRoute ?? null;
  const planProjectId = journey?.projectId ?? draft?.projectId ?? state?.party?.projectId ?? null;
  useEffect(() => {
    if (planProjectId) void loadTerrain(planProjectId);
  }, [planProjectId, loadTerrain]);
  const gridEntry = useTableTopStore((s) => (planProjectId ? s.terrain[planProjectId] : undefined));
  const grid = typeof gridEntry === 'object' ? gridEntry : null;
  const gridStatus: TravelModel['gridStatus'] = !planProjectId ? 'none' : typeof gridEntry === 'object' ? 'ready' : gridEntry === 'error' ? 'error' : 'loading';

  const today = state ? dayOfMinute(state.minute) : 0;
  const pace = journey?.pace ?? draft?.pace ?? DEFAULT_PACE;
  const draftRoute = draft?.route;
  const plan = useMemo(() => {
    if (journey) return journey.plan;
    if (!campaignId || !grid || !draftRoute || draftRoute.length < 4) return null;
    return planTravel(grid, draftRoute, pace, { seed: travelSeed(campaignId, today) });
  }, [journey, campaignId, grid, draftRoute, pace, today]);

  if (!campaignId) return null;
  return { campaignId, state, calendar, today, journey, draft, planProjectId, grid, gridStatus, plan, pace, dayIndex: journeyDayIndex(journey, today) };
}

/** The viewer overlay for a model (null = nothing to draw). Memoise on the model's parts. */
export function travelOverlay(state: TableState | null, plan: TravelPlan | null, planning: boolean): AtlasTravelOverlay | null {
  if (!state) return null;
  const party = state.party;
  const journey = state.journey;
  if (journey && plan) {
    const today = dayOfMinute(state.minute);
    const idx = Math.max(1, journeyDayIndex(journey, today) ?? 1);
    const end = plan.dayList[plan.dayList.length - 1]?.to;
    const onMap = party?.projectId === journey.projectId ? party : null;
    const from = onMap ? { x: onMap.x, y: onMap.y } : plan.dayList[0]?.from;
    const remaining = from && end ? [from.x, from.y, ...routeBetween(journey.route, from, end)] : journey.route;
    return {
      projectId: journey.projectId,
      party: onMap ? { x: onMap.x, y: onMap.y } : null,
      trail: onMap?.trail ?? [],
      route: remaining,
      dayEnds: plan.dayList.filter((d) => d.index >= idx).map((d) => ({ x: d.to.x, y: d.to.y, encounter: d.encounter })),
    };
  }
  const draft = state.draftRoute;
  if (draft && (draft.route.length >= 2 || planning)) {
    const onMap = party?.projectId === draft.projectId ? party : null;
    return {
      projectId: draft.projectId,
      party: onMap ? { x: onMap.x, y: onMap.y } : null,
      trail: onMap?.trail ?? [],
      route: draft.route,
      dayEnds: plan ? plan.dayList.map((d) => ({ x: d.to.x, y: d.to.y, encounter: d.encounter })) : [],
    };
  }
  if (party) return { projectId: party.projectId, party: { x: party.x, y: party.y }, trail: party.trail, route: [], dayEnds: [] };
  return null;
}
