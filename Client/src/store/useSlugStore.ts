import { create } from 'zustand';
import type { SlugKind } from '../routes/slugs';

/** Slugs the route gate learned from GET /slugs/resolve (R8), for rows no domain store has
 * loaded - a cold deep link, the player view's single map. The domain stores stay the main
 * source (routes/paths.ts asks them first); this is only the backstop. Session memory, not
 * persisted: a slug can change on rename, and a stale one would only cost a redirect. */
interface SlugStoreState {
  /** `${kind}:${id}` -> slug */
  slugById: Record<string, string>;
  /** `${kind}:${scopeId}:${slug}` -> id (scope '' for worlds) */
  idBySlug: Record<string, string>;
  remember: (entries: { kind: SlugKind; id: string; slug: string; scope: string }[]) => void;
}

export const slugIdKey = (kind: SlugKind, id: string) => `${kind}:${id}`;
export const slugScopeKey = (kind: SlugKind, scope: string, slug: string) => `${kind}:${scope}:${slug}`;

export const useSlugStore = create<SlugStoreState>((set) => ({
  slugById: {},
  idBySlug: {},
  remember: (entries) => {
    if (entries.length === 0) return;
    set((state) => {
      const slugById = { ...state.slugById };
      const idBySlug = { ...state.idBySlug };
      for (const e of entries) {
        slugById[slugIdKey(e.kind, e.id)] = e.slug;
        idBySlug[slugScopeKey(e.kind, e.scope, e.slug)] = e.id;
      }
      return { slugById, idBySlug };
    });
  },
}));
