import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** The map editor's asset browser drawer (Phase 4, Plan/06 §1: hotkey A). Open/closed is
 * session state; the thumbnail size and the view are remembered (localStorage, UI preference
 * state like usePlayLayoutStore). Any panel can open it - the stamp tool's options, a scatter
 * brush's "Choose stamps…" - through `openAssetBrowser()`. */

export const ASSET_THUMB_SIZES = [96, 128, 160] as const;
export type AssetThumbSize = (typeof ASSET_THUMB_SIZES)[number];
export type AssetBrowserView = 'all' | 'favorites' | 'recent';

interface AssetBrowserState {
  open: boolean;
  thumbSize: AssetThumbSize;
  view: AssetBrowserView;
  setOpen: (open: boolean) => void;
  toggle: () => void;
  setThumbSize: (size: AssetThumbSize) => void;
  setView: (view: AssetBrowserView) => void;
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
    }),
    {
      name: 'worldwatcher-editor-asset-browser',
      version: 1,
      partialize: (s) => ({ thumbSize: s.thumbSize, view: s.view }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AssetBrowserState>;
        return {
          ...current,
          thumbSize: (ASSET_THUMB_SIZES as readonly number[]).includes(p.thumbSize as number) ? (p.thumbSize as AssetThumbSize) : current.thumbSize,
          view: p.view === 'favorites' || p.view === 'recent' || p.view === 'all' ? p.view : current.view,
        };
      },
    },
  ),
);

export const openAssetBrowser = () => useAssetBrowserStore.getState().setOpen(true);
export const toggleAssetBrowser = () => useAssetBrowserStore.getState().toggle();
