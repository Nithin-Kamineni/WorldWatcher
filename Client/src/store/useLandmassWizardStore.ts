import { create } from 'zustand';
import type { LandmassMode } from '../editor/core/procgen/applyLandmass';
import { LANDMASS_DEFAULTS, type LandmassParams } from '../editor/core/procgen/landmass';

/** The map editor's landmass wizard: whether it is open, and the last settings (kept for the
 * session, so "generate again with a new seed" starts where the DM left off). UI state only -
 * not persisted, not part of the document. A seed of 0 means "pick a random one on open". */
interface LandmassWizardState {
  open: boolean;
  last: LandmassParams & { mode: LandmassMode };
  setOpen(open: boolean): void;
  remember(p: LandmassParams & { mode: LandmassMode }): void;
}

export const useLandmassWizardStore = create<LandmassWizardState>((set) => ({
  open: false,
  last: { ...LANDMASS_DEFAULTS, seed: 0, mode: 'replace' },
  setOpen: (open) => set({ open }),
  remember: (last) => set({ last }),
}));

/** Tool rail button / Ctrl+G. */
export const openLandmassWizard = (): void => useLandmassWizardStore.getState().setOpen(true);
