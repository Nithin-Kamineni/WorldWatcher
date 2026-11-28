import { createContext, useContext } from 'react';
import { useParams } from 'react-router-dom';

/** The ids behind the current URL's entity segments (R8). Same keys as the route params, so
 * a page swaps `useParams()` for `useRouteIds()` and nothing else changes - except that the
 * values are ids even when the URL spells them as slugs. */
export interface RouteIds {
  worldId?: string;
  campaignId?: string;
  mapId?: string;
  noteId?: string;
  chatId?: string;
  entryId?: string;
  /** Map editor project (ED1). */
  projectId?: string;
}

export const RouteIdsContext = createContext<RouteIds | null>(null);

/** Use this, never `useParams`, for worldId / campaignId / mapId / noteId / chatId / entryId.
 * RouteIdsGate (the layout route around every /w/... page) has already resolved each segment,
 * slug or legacy UUID, to its id before the page renders. Outside the gate it falls back to
 * the raw params, which is only ever the case for a route that carries ids anyway. */
export function useRouteIds(): RouteIds {
  const resolved = useContext(RouteIdsContext);
  const params = useParams<Record<keyof RouteIds, string>>();
  return resolved ?? params;
}
