import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { normalizeSavedFilter, type SavedAssetFilter } from '../editor/core/assets/suggest';

/** The map editor's asset browser drawer (Phase 4, Plan/06 §1: hotkey A). Open/closed is
 * session state; the thumbnail size and the view are remembered (localStorage, UI preference
 * state like usePlayLayoutStore). Any panel can open it - the stamp tool's options, a scatter
 * brush's "Choose stamps…" - through `openAssetBrowser()`. */

export const ASSET_THUMB_SIZES = [96, 128, 160] as const;
export type AssetThumbSize = (typeof ASSET_THUMB_SIZES)[number];
/** 'mine' (Plan/11 UI5): your own uploads, where a tile's â‹¯ renames / re-anchors / deletes. */
export type AssetBrowserView = 'all' | 'favorites' | 'recent' | 'mine';
const VIEWS: readonly AssetBrowserView[] = ['all', 'favorites', 'recent', 'mine'];

interface AssetBrowserState {
  open: boolean;
  thumbSize: AssetThumbSize;
  view: AssetBrowserView;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setThumbSize: (size: AssetThumbSize) => void;
  setView: (view: AssetBrowserView) => void;
  /** Plan/09 ART7: named filter sets ("palettes"), per mode. */
  savedFilters: SavedAssetFilter[];
  saveFilter: (f: Omit<SavedAssetFilter, 'id'>) => SavedAssetFilter;
  deleteFilter: (id: string) => void;
}

export const useAssetBrowserStore = create<AssetBrowserState>()(
  persist(
    (set) => ({
      open: false,
      thumbSize: 96,
      view: 'all',
      setOpen: (open) => set({ open }),
      toggle: () => set((s) => ({ open: !s.open })),
      setThumbSize: (thumbSize) => set({ thumbSize }),
      setView: (view) => set({ view }),
      savedFilters: [],
      saveFilter: (f) => {
        const saved: SavedAssetFilter = { ...f, id: `f${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}` };
        // Same name in the same mode replaces it.
        set((s) => ({ savedFilters: [...s.savedFilters.filter((x) => !(x.mode === f.mode && x.name === f.name)), saved] }));
        return saved;
      },
      deleteFilter: (id) => set((s) => ({ savedFilters: s.savedFilters.filter((x) => x.id !== id) })),
    }),
    {
      name: 'worldwatcher-editor-asset-browser',
      version: 1,
      partialize: (s) => ({ thumbSize: s.thumbSize, view: s.view, savedFilters: s.savedFilters }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AssetBrowserState>;
        return {
          ...current,
          thumbSize: (ASSET_THUMB_SIZES as readonly number[]).includes(p.thumbSize as number) ? (p.thumbSize as AssetThumbSize) : current.thumbSize,
          view: VIEWS.includes(p.view as AssetBrowserView) ? (p.view as AssetBrowserView) : current.view,
          // A record from before saved filters existed has none (and bad entries are dropped).
          savedFilters: Array.isArray(p.savedFilters) ? p.savedFilters.map(normalizeSavedFilter).filter((x): x is SavedAssetFilter => !!x) : [],
        };
      },
    },
  ),
);

export const openAssetBrowser = () => useAssetBrowserStore.getState().setOpen(true);
export const toggleAssetBrowser = () => useAssetBrowserStore.getState().toggle();
