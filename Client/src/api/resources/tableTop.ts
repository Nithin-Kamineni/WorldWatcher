/** Plan 12 S10 "At the table": the world's calendar, each campaign's table state (date, party,
 * journey) and an atlas map's terrain grid for the travel planner.
 *
 * Opaque JSON both ways - the store (`useTableTopStore`) normalises what comes back, so a record
 * written by an older client (or by hand) never reaches the UI raw. Light: no editor imports, so
 * the Atlas page's travel panel can use it. */
import { apiGet, apiPut } from '../client';
import type { ApiTableState, ApiTerrainGrid, ApiWorldCalendar, ApiWorldTableState } from '../types';

export const getWorldCalendar = (worldId: string) => apiGet<ApiWorldCalendar>(`/worlds/${worldId}/calendar`);

export const putWorldCalendar = (worldId: string, calendar: unknown | null) => apiPut<ApiWorldCalendar>(`/worlds/${worldId}/calendar`, { calendar });

export const getTableState = (campaignId: string) => apiGet<ApiTableState>(`/campaigns/${campaignId}/table-state`);

export const putTableState = (campaignId: string, state: unknown | null) => apiPut<ApiTableState>(`/campaigns/${campaignId}/table-state`, { state });

/** Every campaign of a world with its table state (where each party is, for the Atlas page). */
export const listWorldTableStates = (worldId: string) => apiGet<ApiWorldTableState[]>(`/worlds/${worldId}/table-states`);

export const getAtlasTerrain = (projectId: string) => apiGet<ApiTerrainGrid>(`/atlas/projects/${projectId}/terrain`);
