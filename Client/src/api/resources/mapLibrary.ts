import { apiGet, apiPost, type Page } from '../client';
import type { ApiMap, ApiMapLibraryItem, ApiMapTagFacet } from '../types';

/** The shared battle-map library: maps with no campaign, seeded by
 * Database/Maintainance/scripts/seed_map_library.py. Tags filter facet-style on the server -
 * the same namespace ORs, different namespaces AND (Server/app/services/map_tags.py). */
export interface LibraryQuery {
  q?: string;
  tags?: readonly string[];
  limit?: number;
  offset?: number;
}

export const listLibraryMaps = (query: LibraryQuery) =>
  apiGet<Page<ApiMapLibraryItem>>('/map-library', { ...query, q: query.q?.trim() || undefined });

/** Tag counts over the maps the current search/filters leave. */
export const listLibraryFacets = (query: Pick<LibraryQuery, 'q' | 'tags'>) =>
  apiGet<ApiMapTagFacet[]>('/map-library/facets', { ...query, q: query.q?.trim() || undefined });

/** Copies a library map and its floors into a campaign. The floors point at the same image
 * assets, so nothing is duplicated; the copy starts with no tokens, walls or fog. */
export const addLibraryMapToCampaign = (mapId: string, campaignId: string) =>
  apiPost<ApiMap>(`/map-library/${mapId}/add-to-campaign`, { campaign_id: campaignId });
