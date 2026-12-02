import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** Atlas viewer UI preferences (ED8), persisted to localStorage like usePlayLayoutStore.
 *
 * Per map (project id): which pin groups the viewer hid and whether territories are shown. These
 * are the VIEWER's toggles - they never touch the document's own `layer.visible`. Plus the
 * world-wide "preview as players" switch and whether the legend panel is open. */
export interface AtlasMapPrefs {
  /** Pin-group (layer) ids hidden in this viewer. */
  hiddenGroups: string[];
  showTerritories: boolean;
}

export const DEFAULT_ATLAS_MAP_PREFS: AtlasMapPrefs = { hiddenGroups: [], showTerritories: true };

interface AtlasViewerState {
  maps: Record<string, AtlasMapPrefs>;
  /** "Preview as players" per world. */
  playerPreview: Record<string, boolean>;
  legendOpen: boolean;
  /** Plan/10 GLB-S3: the Atlas globe's day / night shading and 15° graticule (viewer-wide, like
   * the editor's GlobeChrome toggles). Both default off: the map should read edge to edge. */
  globeLighting: boolean;
  globeGraticule: boolean;
  /** Plan 12 S9 (F18): moving water and cloud shadows in Present. Off by default. */
  livingAtlas: boolean;
  setLivingAtlas: (on: boolean) => void;
  toggleGroup: (projectId: string, layerId: string) => void;
  setGroupsHidden: (projectId: string, layerIds: string[]) => void;
  setShowTerritories: (projectId: string, on: boolean) => void;
  setPlayerPreview: (worldId: string, on: boolean) => void;
  setLegendOpen: (open: boolean) => void;
  setGlobeOptions: (opts: { lighting?: boolean; graticule?: boolean }) => void;
}

/** A persisted record may predate a field (CLAUDE.md "Both Play stores must tolerate older
 * persisted records") - fill in whatever is missing. Pure. */
export function resolveAtlasMapPrefs(raw: Partial<AtlasMapPrefs> | undefined): AtlasMapPrefs {
  return {
    hiddenGroups: Array.isArray(raw?.hiddenGroups) ? raw.hiddenGroups.filter((x): x is string => typeof x === 'string') : [],
    showTerritories: typeof raw?.showTerritories === 'boolean' ? raw.showTerritories : true,
  };
}

const EMPTY: AtlasMapPrefs = DEFAULT_ATLAS_MAP_PREFS;

/** Stable selector result for one map (same object until it changes). */
export const selectAtlasMapPrefs = (projectId: string | undefined) => (s: AtlasViewerState) =>
  (projectId && s.maps[projectId]) || EMPTY;

export const useAtlasViewerStore = create<AtlasViewerState>()(
  persist(
    (set) => ({
      maps: {},
      playerPreview: {},
      legendOpen: true,
      globeLighting: false,
      globeGraticule: false,
      livingAtlas: false,
      setLivingAtlas: (on) => set({ livingAtlas: on }),
      toggleGroup: (projectId, layerId) =>
        set((s) => {
          const cur = resolveAtlasMapPrefs(s.maps[projectId]);
          const hidden = cur.hiddenGroups.includes(layerId) ? cur.hiddenGroups.filter((x) => x !== layerId) : [...cur.hiddenGroups, layerId];
          return { maps: { ...s.maps, [projectId]: { ...cur, hiddenGroups: hidden } } };
        }),
      setGroupsHidden: (projectId, layerIds) =>
        set((s) => ({ maps: { ...s.maps, [projectId]: { ...resolveAtlasMapPrefs(s.maps[projectId]), hiddenGroups: [...layerIds] } } })),
      setShowTerritories: (projectId, on) =>
        set((s) => ({ maps: { ...s.maps, [projectId]: { ...resolveAtlasMapPrefs(s.maps[projectId]), showTerritories: on } } })),
      setPlayerPreview: (worldId, on) => set((s) => ({ playerPreview: { ...s.playerPreview, [worldId]: on } })),
      setLegendOpen: (open) => set({ legendOpen: open }),
      setGlobeOptions: (opts) =>
        set((s) => ({ globeLighting: opts.lighting ?? s.globeLighting, globeGraticule: opts.graticule ?? s.globeGraticule })),
    }),
    {
      name: 'worldwatcher-atlas-viewer',
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AtlasViewerState>;
        const maps: Record<string, AtlasMapPrefs> = {};
        if (p.maps && typeof p.maps === 'object') for (const [k, v] of Object.entries(p.maps)) maps[k] = resolveAtlasMapPrefs(v);
        return {
          ...current,
          maps,
          playerPreview: p.playerPreview && typeof p.playerPreview === 'object' ? p.playerPreview : {},
          legendOpen: typeof p.legendOpen === 'boolean' ? p.legendOpen : true,
          globeLighting: typeof p.globeLighting === 'boolean' ? p.globeLighting : false,
          globeGraticule: typeof p.globeGraticule === 'boolean' ? p.globeGraticule : false,
          livingAtlas: typeof p.livingAtlas === 'boolean' ? p.livingAtlas : false,
        };
      },
    },
  ),
);
