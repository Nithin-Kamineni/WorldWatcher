/** Atlas page domain types (map editor Phase 8). The resolved-link shape is the editor core's
 * `ResolvedEntity` (editor/core/atlas/links.ts, pure and light) so the viewer, the editor and
 * exports share one type. */
export type { ResolvedEntity } from '../editor/core/atlas/links';
export type { PinEntityType, PinLink } from '../editor/core/document/pins';
import type { GlobeFrame } from '../editor/core/atlas/geoFrame';

export interface EntitySearchHit {
  type: import('../editor/core/document/pins').PinEntityType;
  id: string;
  name: string;
  subtitle: string | null;
  campaignId: string | null;
  campaignName: string | null;
}

export interface AtlasProjectCard {
  id: string;
  worldId: string;
  parentProjectId: string | null;
  name: string;
  slug: string | null;
  width: number;
  height: number;
  thumbnailAssetId: string | null;
  renderedAssetId: string | null;
  playerAssetId: string | null;
  updatedAt: string;
  childCount: number;
  /** Detail maps: the crop rect in the parent's canvas px (the viewer's dashed outline). */
  parentRect?: { x: number; y: number; width: number; height: number } | null;
  /** Plan 12 S5: a globe child's frame (its true outline on the parent); null = the rect. */
  parentFrame?: GlobeFrame | null;
  /** UI7: the revision the GM render was published at (null = never published). */
  publishedRevision?: number | null;
  /** UI7: saved since that publish - the card's "changed since publish" dot. */
  editedSincePublish?: boolean;
}

export interface AtlasOverview {
  worldId: string;
  /** The world's chosen hero map, or null (not chosen). */
  explicitHeroId: string | null;
  /** The hero actually shown: the chosen one, else the most recently edited top-level map. */
  heroId: string | null;
  /** Top-level atlas maps, most recently edited first. */
  maps: AtlasProjectCard[];
}

export interface BreadcrumbItem {
  id: string;
  name: string;
  slug: string | null;
}

export interface PlayerProject {
  id: string;
  worldId: string;
  name: string;
  slug: string | null;
  width: number;
  height: number;
  playerAssetId: string | null;
  revision: number;
  /** Already through THE player filter server-side; migrate() it before use. */
  document: unknown;
}

/** The Atlas viewer's light read (GET /atlas/projects/{id}/view): pins, territories, the pin-group
 * and territory layers' meta, canvas and renders - never stamps / paths / labels / raster. */
export interface AtlasView {
  id: string;
  worldId: string;
  parentProjectId: string | null;
  name: string;
  slug: string | null;
  width: number;
  height: number;
  revision: number;
  /** The GM render; null on player reads. */
  renderedAssetId: string | null;
  playerAssetId: string | null;
  /** Normalised with migrate()'s rules on the client (atlas resource). */
  canvas: import('../editor/core/document/types').CanvasSpec;
  layers: Array<Pick<import('../editor/core/document/types').Layer, 'id' | 'kind' | 'name' | 'visible' | 'gmOnly' | 'params'>>;
  pins: import('../editor/core/document/pins').PinItem[];
  regions: import('../editor/core/document/vector').RegionItem[];
  parent: { projectId: string; rect: { x: number; y: number; width: number; height: number } } | null;
  /** Phase 8 publish: the revision the shown render (GM, or the player render on player reads)
   * was published at - null = never - and whether the map was edited since (the viewer's chip). */
  publishedRevision: number | null;
  editedSincePublish: boolean;
  /** Plan/10 GLB3: 'equirect' = a 2:1 globe map (the server mirrors canvas.projection). */
  projection: 'flat' | 'equirect';
  /** Plan/10 GLB2: the Unexplored mask at 1:16 as a PNG (absolute URL; 255 = unexplored), or null
   * when nothing is hidden. Only the shape - player-safe. The viewer masks territory outlines
   * and names with it in player mode. */
  unexploredMaskUrl: string | null;
  /** Plan/10 GLB-S3: the blackout's share of the map's AREA (0..1; on a globe, of the sphere's
   * surface) and its style - the legend's "Unexplored 46%". Null = no Unexplored layer. */
  unexplored: UnexploredInfo | null;
  /** Plan 12 S9 (F18 living atlas): where the sea is, 1:16 grayscale PNG (absolute URL, 255 =
   * open water). On player reads water under the Unexplored blackout is 0, so the shimmer never
   * outlines a hidden coast. Null = no land layer (the effect then draws clouds only). */
  waterMaskUrl: string | null;
}

/** Plan 12 S9 (F14): one hit of the world-wide place search (`GET /atlas/worlds/{id}/places`):
 * a map, a pin (by its linked entity's live name), a label or a named territory on ANY atlas map
 * of the world, with its path up the chain so the viewer can fly there through every level. */
export interface AtlasPlaceHit {
  kind: 'map' | 'pin' | 'label' | 'territory';
  /** The item's id (pin / label / region), or the project id for kind 'map'. */
  id: string;
  name: string;
  /** "Town", "Bay map", "Landmark, tier 4"... - short, shown before the path. */
  subtitle: string;
  /** The map the place is on (the map itself for kind 'map'). */
  projectId: string;
  /** Where on that map, in its canvas px (a territory: its centroid). Null for kind 'map'. */
  x: number | null;
  y: number | null;
  /** Top-level map first, ending with `projectId`. */
  chain: Array<{ id: string; name: string }>;
}

export interface UnexploredInfo {
  fraction: number;
  style: 'parchment' | 'black' | 'mist';
}

/** Plan/10 GLB-S3, GM only: how much the blackout hides from players, counted by THE player filter
 * on the server (`getUnexploredSummary`). Never derived on the client. */
export interface UnexploredSummary {
  unexplored: UnexploredInfo | null;
  hidden: { pins: number; labels: number; territories: number; detailMaps: number };
}
