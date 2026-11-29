import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ItemUsageMap } from './useItemUsageStore';

/** The map editor asset browser's usefulness signals (Phase 4): how often each stamp was picked,
 * and the recently picked list. Same counter shape as useItemUsageStore, so the browser ranks
 * through the same `usageScore` / `rankByUsefulness` (editor/core/assets/priority.ts).
 *
 * Per user, not per campaign: the stamp library is one global catalogue and a map project is
 * world-scoped, so there is no campaign to file it under. localStorage only (UI preference
 * state, like usePlayLayoutStore); no server copy yet. */

export const RECENT_ASSETS_MAX = 40;

interface EditorAssetUsageState {
  usage: ItemUsageMap;
  /** Most recent first. */
  recent: string[];
  /** Picked into the palette (a real use). */
  recordUse: (assetId: string) => void;
  recordUses: (assetIds: readonly string[]) => void;
  forget: (assetId: string) => void;
}

function bumped(usage: ItemUsageMap, id: string, now: number): ItemUsageMap {
  const cur = usage[id] ?? { rolls: 0, opens: 0, lastUsedAt: 0 };
  return { ...usage, [id]: { ...cur, rolls: cur.rolls + 1, lastUsedAt: now } };
}

export const useEditorAssetUsageStore = create<EditorAssetUsageState>()(
  persist(
    (set) => ({
      usage: {},
      recent: [],
      recordUse: (assetId) => set((s) => ({ usage: bumped(s.usage, assetId, Date.now()), recent: [assetId, ...s.recent.filter((r) => r !== assetId)].slice(0, RECENT_ASSETS_MAX) })),
      recordUses: (assetIds) =>
        set((s) => {
          const now = Date.now();
          let usage = s.usage;
          for (const id of assetIds) usage = bumped(usage, id, now);
          const recent = [...assetIds, ...s.recent.filter((r) => !assetIds.includes(r))].slice(0, RECENT_ASSETS_MAX);
          return { usage, recent };
        }),
      forget: (assetId) =>
        set((s) => {
          const usage = { ...s.usage };
          delete usage[assetId];
          return { usage, recent: s.recent.filter((r) => r !== assetId) };
        }),
    }),
    {
      name: 'worldwatcher-editor-asset-usage',
      version: 1,
      // Tolerate older / hand-edited records (CLAUDE.md "Both Play stores must tolerate older
      // persisted records" - same rule here).
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<EditorAssetUsageState>;
        return {
          ...current,
          usage: p.usage && typeof p.usage === 'object' ? p.usage : {},
          recent: Array.isArray(p.recent) ? p.recent.filter((r) => typeof r === 'string').slice(0, RECENT_ASSETS_MAX) : [],
        };
      },
    },
  ),
);
