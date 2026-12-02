/** Atlas page, pin links and player-safe reads (map editor Phase 8, Server routers/atlas.py).
 *
 * LIGHT on purpose: the Atlas viewer imports this, and it must not pull in the editor bundle - so
 * no imports from editor/core beyond the pure atlas/links + document/pins types. */
import { apiGet, apiPost, apiPut, apiUrl } from '../client';
import type { ApiAtlasPlaceHit, ApiAtlasView, ApiAtlasOverview, ApiUnexploredInfo, ApiUnexploredSummary, ApiBreadcrumbItem, ApiAtlasProjectCard, ApiEntitySearchHit, ApiPlayerProject, ApiResolvedLink } from '../types';
import { adaptAtlasOverview, adaptAtlasProjectCard, adaptEntitySearchHit, adaptPlayerProject, adaptResolvedLink } from '../adapters';
import { normalizePins, type PinEntityType, type PinLink } from '../../editor/core/document/pins';
import { normalizeRegions } from '../../editor/core/document/vector';
import type { ResolvedEntity } from '../../editor/core/atlas/links';
import type { AtlasOverview, AtlasPlaceHit, AtlasProjectCard, AtlasView, BreadcrumbItem, EntitySearchHit, PlayerProject, UnexploredInfo, UnexploredSummary } from '../../types/atlas';

export async function getAtlasOverview(worldId: string): Promise<AtlasOverview> {
  return adaptAtlasOverview(await apiGet<ApiAtlasOverview>(`/atlas/worlds/${worldId}`));
}

export async function setAtlasHero(worldId: string, projectId: string | null): Promise<AtlasOverview> {
  return adaptAtlasOverview(await apiPut<ApiAtlasOverview>(`/atlas/worlds/${worldId}/hero`, { project_id: projectId }));
}

/** Live names / previews for links (batch; see editor/core/atlas/links.ts createLinkResolver). */
export async function resolveAtlasLinks(worldId: string, links: PinLink[], opts: { player?: boolean } = {}): Promise<ResolvedEntity[]> {
  if (!links.length) return [];
  const rows = await apiPost<ApiResolvedLink[]>('/atlas/links/resolve', { world_id: worldId, links, player: !!opts.player });
  return rows.map(adaptResolvedLink);
}

export async function searchAtlasEntities(worldId: string, q: string, types?: PinEntityType[], limit = 20): Promise<EntitySearchHit[]> {
  const rows = await apiGet<ApiEntitySearchHit[]>('/atlas/entities', { world_id: worldId, q, limit, ...(types?.length ? { types: types.join(',') } : {}) });
  return rows.map(adaptEntitySearchHit);
}

export async function getAtlasBreadcrumb(projectId: string): Promise<BreadcrumbItem[]> {
  return apiGet<ApiBreadcrumbItem[]>(`/atlas/projects/${projectId}/breadcrumb`);
}

/** Detail maps of a map. `player`: those entirely under the blackout are left out (Plan/10 GLB8). */
export async function getAtlasChildren(projectId: string, opts: { player?: boolean } = {}): Promise<AtlasProjectCard[]> {
  return (await apiGet<ApiAtlasProjectCard[]>(`/atlas/projects/${projectId}/children`, opts.player ? { player: 'true' } : {})).map(adaptAtlasProjectCard);
}

/** The document through the server's player filter + the player render only. */
export async function getPlayerProject(projectId: string): Promise<PlayerProject> {
  return adaptPlayerProject(await apiGet<ApiPlayerProject>(`/atlas/projects/${projectId}/player`));
}

/** The viewer's light read; `player` runs THE player filter server-side and drops the GM render. */
export async function getAtlasView(projectId: string, opts: { player?: boolean } = {}): Promise<AtlasView> {
  const r = await apiGet<ApiAtlasView>(`/atlas/projects/${projectId}/view`, opts.player ? { player: 'true' } : {});
  return {
    id: r.id,
    worldId: r.world_id,
    parentProjectId: r.parent_project_id,
    name: r.name,
    slug: r.slug,
    width: r.width,
    height: r.height,
    revision: r.revision,
    renderedAssetId: r.rendered_asset_id,
    playerAssetId: r.player_asset_id,
    canvas: { ...(r.canvas as object), width: (r.canvas as { width?: number }).width ?? r.width, height: (r.canvas as { height?: number }).height ?? r.height } as AtlasView['canvas'],
    layers: r.layers as AtlasView['layers'],
    pins: normalizePins(r.pins),
    regions: normalizeRegions(r.regions),
    parent: (r.parent as AtlasView['parent']) ?? null,
    publishedRevision: r.published_revision ?? null,
    editedSincePublish: !!r.edited_since_publish,
    projection: r.projection === 'equirect' ? 'equirect' : 'flat',
    unexploredMaskUrl: r.unexplored_mask_url ? apiUrl(r.unexplored_mask_url) : null,
    unexplored: adaptUnexploredInfo(r.unexplored),
    waterMaskUrl: r.water_mask_url ? apiUrl(r.water_mask_url) : null,
  };
}

/** Plan 12 S9 (F14): find a place on ANY atlas map of the world, every level. `player` searches
 * only what THE player filter leaves (server-side). Empty `q` = no request, no hits. */
export async function searchAtlasPlaces(worldId: string, q: string, opts: { player?: boolean; limit?: number } = {}): Promise<AtlasPlaceHit[]> {
  if (!q.trim()) return [];
  const rows = await apiGet<ApiAtlasPlaceHit[]>(`/atlas/worlds/${worldId}/places`, {
    q,
    ...(opts.player ? { player: 'true' } : {}),
    ...(opts.limit ? { limit: opts.limit } : {}),
  });
  return rows.map((h) => ({
    kind: h.kind,
    id: h.id,
    name: h.name,
    subtitle: h.subtitle,
    projectId: h.project_id,
    x: h.x ?? null,
    y: h.y ?? null,
    chain: (h.chain ?? []).map((c) => ({ id: c.id, name: c.name })),
  }));
}

function adaptUnexploredInfo(u: ApiUnexploredInfo | null | undefined): UnexploredInfo | null {
  if (!u || typeof u.fraction !== 'number') return null;
  return { fraction: Math.max(0, Math.min(1, u.fraction)), style: u.style === 'black' || u.style === 'mist' ? u.style : 'parchment' };
}

/** Plan/10 GLB-S3, GM only: the blackout's share + how many pins / labels / territories / detail
 * maps it hides from players, counted by THE player filter server-side. */
export async function getUnexploredSummary(projectId: string): Promise<UnexploredSummary> {
  const r = await apiGet<ApiUnexploredSummary>(`/atlas/projects/${projectId}/unexplored/summary`);
  const h = r.hidden ?? { pins: 0, labels: 0, territories: 0, detail_maps: 0 };
  return { unexplored: adaptUnexploredInfo(r.unexplored), hidden: { pins: h.pins ?? 0, labels: h.labels ?? 0, territories: h.territories ?? 0, detailMaps: h.detail_maps ?? 0 } };
}

/** Plan 12 S11 (F21): the maps an atlas book would print, in book order (hero first, each map
 * followed by its detail maps); `player` drops what players never get. */
export interface AtlasBookPlanItem {
  id: string;
  name: string;
  parent_id: string | null;
  depth: number;
  chain: Array<{ id: string; name: string }>;
  has_render: boolean;
  width: number | null;
  height: number | null;
}

export async function getAtlasBookPlan(worldId: string, opts: { player?: boolean } = {}): Promise<AtlasBookPlanItem[]> {
  return apiGet<AtlasBookPlanItem[]>(`/atlas/worlds/${worldId}/book-plan`, opts.player ? { player: 'true' } : {});
}
