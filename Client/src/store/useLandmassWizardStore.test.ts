import { describe, expect, it } from 'vitest';
import { WORLD_DEFAULTS } from '../editor/core/worldgen/settings';
import { useLandmassWizardStore, WORLD_WIZARD_DEFAULTS } from './useLandmassWizardStore';

describe('useLandmassWizardStore', () => {
  it('opens on the world engine with default settings and a random seed', () => {
    const s = useLandmassWizardStore.getState();
    expect(s.kind).toBe('world');
    expect(s.world).toEqual(WORLD_WIZARD_DEFAULTS);
    expect(s.world.seed).toBe(0);
  });

  it('fills missing world fields with defaults and clamps out-of-range ones', () => {
    useLandmassWizardStore.getState().rememberWorld({ seed: 7, landPct: 400, continents: 0 } as never);
    const w = useLandmassWizardStore.getState().world;
    expect(w.seed).toBe(7);
    expect(w.landPct).toBe(95);
    expect(w.continents).toBe(1);
    expect(w.plates).toBe(WORLD_DEFAULTS.plates);
    expect(w.roughness).toBe(WORLD_DEFAULTS.roughness);
  });

  it('only knows two generators', () => {
    useLandmassWizardStore.getState().setKind('classic');
    expect(useLandmassWizardStore.getState().kind).toBe('classic');
    useLandmassWizardStore.getState().setKind('bogus' as never);
    expect(useLandmassWizardStore.getState().kind).toBe('world');
  });
});
