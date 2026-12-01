import { create } from 'zustand';

/** The entity kinds the command palette's search returns, and that a page can attach an
 * action to (see `PaletteRegistration.entityActions`). */
export type PaletteEntityKind = 'creature' | 'npc' | 'spell' | 'item' | 'condition';

export interface PaletteEntityRef {
  kind: PaletteEntityKind;
  id: string;
  name: string;
}

/** One row a page adds to the palette. The palette closes itself before calling `onSelect`. */
export interface PaletteCommand {
  id: string;
  label: string;
  sublabel?: string;
  /** Words that should also find it ("add", "token"), not shown. */
  keywords?: string[];
  onSelect: () => void;
  /** A second thing the row can do - right-click the row, or Ctrl+Enter on it (the editor's
   * "Assign key…", Plan/11 UI6). The palette closes itself first, like `onSelect`. */
  secondary?: { label: string; onSelect: () => void };
}

/** What a mounted page contributes to the palette (via `usePaletteCommands`):
 * - `commands`: rows shown under "This page", searchable like any other row.
 * - `entityActions`: an extra row per matching entity hit, e.g. the map page turns each
 *   creature hit into "Add Goblin to map". Return null to skip an entity. */
export interface PaletteRegistration {
  commands?: PaletteCommand[];
  entityActions?: Partial<Record<PaletteEntityKind, (entity: PaletteEntityRef) => PaletteCommand | null>>;
}

interface PaletteCommandState {
  /** Keyed by the registering page's source id, so two pages (or a remount) never clash and
   * unmounting removes exactly what that page added. */
  bySource: Record<string, PaletteRegistration>;
  register: (source: string, registration: PaletteRegistration) => void;
  unregister: (source: string) => void;
}

/** Session-only, page-scoped palette commands - not persisted: a command exists exactly while
 * the page that registered it is mounted. */
export const usePaletteCommandStore = create<PaletteCommandState>((set) => ({
  bySource: {},
  register: (source, registration) => set((s) => ({ bySource: { ...s.bySource, [source]: registration } })),
  unregister: (source) =>
    set((s) => {
      if (!(source in s.bySource)) return s;
      const next = { ...s.bySource };
      delete next[source];
      return { bySource: next };
    }),
}));
