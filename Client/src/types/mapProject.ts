/** A map editor project as the rest of the app sees it (list rows, entry points). The editable
 * document itself lives in editor/core/document/types.ts. */
export type MapProjectMode = 'atlas' | 'battlemap';

export interface MapProjectSummary {
  id: string;
  worldId: string;
  campaignId: string | null;
  parentProjectId: string | null;
  mode: MapProjectMode;
  name: string;
  slug: string | null;
  width: number;
  height: number;
  thumbnailAssetId: string | null;
  renderedAssetId: string | null;
  /** Phase 8: the render players see (no GM-only layers). */
  playerAssetId: string | null;
  linkedMapId: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
