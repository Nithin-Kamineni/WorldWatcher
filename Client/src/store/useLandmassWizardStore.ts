import { create } from 'zustand';
import type { LandmassMode } from '../editor/core/procgen/applyLandmass';
import { LANDMASS_DEFAULTS, type LandmassParams } from '../editor/core/procgen/landmass';
import { normalizeWorldSettings, WORLD_DEFAULTS, type WorldSettings } from '../editor/core/worldgen/settings';

/** Which generator the wizard shows: Plan 12's world engine (the default) or the older
 * noise-pattern generator, kept as "Classic shapes". */
export type LandmassWizardKind = 'world' | 'classic';

/** The map editor's landmass wizard (Ctrl+G): whether it is open, which generator it showed last,
 * and the last settings of each (kept for the session, so "generate again with a new seed" starts
 * where the DM left off). UI state only - not persisted, not part of the document. A seed of 0
 * means "pick a random one on open". */
interface LandmassWizardState {
  open: boolean;
  kind: LandmassWizardKind;
  last: LandmassParams & { mode: LandmassMode };
  world: WorldSettings;
  setOpen(open: boolean): void;
  setKind(kind: LandmassWizardKind): void;
  remember(p: LandmassParams & { mode: LandmassMode }): void;
  rememberWorld(p: Partial<WorldSettings>): void;
}

export const WORLD_WIZARD_DEFAULTS: WorldSettings = { ...WORLD_DEFAULTS, seed: 0 };

export const useLandmassWizardStore = create<LandmassWizardState>((set) => ({
  open: false,
  kind: 'world',
  last: { ...LANDMASS_DEFAULTS, seed: 0, mode: 'replace' },
  world: WORLD_WIZARD_DEFAULTS,
  setOpen: (open) => set({ open }),
  setKind: (kind) => set({ kind: kind === 'classic' ? 'classic' : 'world' }),
  remember: (last) => set({ last }),
  // Normalised, so a partial or hand-made record can never reach the generator out of range.
  rememberWorld: (p) => set({ world: normalizeWorldSettings({ ...WORLD_WIZARD_DEFAULTS, ...p }) }),
}));

/** Tool rail button / Ctrl+G. */
export const openLandmassWizard = (): void => useLandmassWizardStore.getState().setOpen(true);
