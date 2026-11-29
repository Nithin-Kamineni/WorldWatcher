import { describe, expect, it } from 'vitest';
import { BANK_MATERIALS, bankThemeFallback } from './bankMaterials';
import { GENERATED_MATERIAL_IDS, MATERIALS, getMaterial, isMaterialId } from './materials';

describe('asset bank materials (Phase 8)', () => {
  it('appends the bank after the generated and Wonderdraft materials (shape tool indices stay put)', () => {
    // The first 12 generated ones lead; Phase 7's three floors are appended after the bank.
    expect(MATERIALS.slice(0, 12).every((m) => m.source === 'generated')).toBe(true);
    expect(MATERIALS.slice(-3).map((m) => m.id)).toEqual(GENERATED_MATERIAL_IDS.slice(12));
    expect(MATERIALS[12].id).toBe('wd:Paper');
    expect(MATERIALS[17].id).toBe('wd:Black & White');
    const bank = MATERIALS.slice(18, 18 + BANK_MATERIALS.length);
    expect(bank.length).toBe(BANK_MATERIALS.length);
    expect(bank.every((m) => m.source === 'bank')).toBe(true);
    expect(new Set(MATERIALS.map((m) => m.id)).size).toBe(MATERIALS.length);
  });

  it('registers bank:<name> ids with a texture name, flat colour and repeat', () => {
    const m = getMaterial('bank:cobbles')!;
    expect(m).toMatchObject({ source: 'bank', textureName: 'cobbles', group: 'Stone' });
    expect(isMaterialId('bank:aged-paper')).toBe(true);
    expect(isMaterialId('bank:nope')).toBe(false);
    for (const b of BANK_MATERIALS) {
      expect(b.name).toMatch(/^[a-z0-9-]+$/);
      expect(b.flat).toMatch(/^#[0-9a-f]{6}$/);
      expect(b.repeatPx).toBeGreaterThan(0);
    }
  });

  it('stands in for a missing Wonderdraft ground / water texture', () => {
    expect(bankThemeFallback('ground', 'Paper')).toBe('aged-paper');
    expect(bankThemeFallback('water', 'Feudal')).toBe('aged-paper');
    expect(bankThemeFallback('ground', 'Black & White')).toBe('creased-paper');
    expect(bankThemeFallback('ground', 'none')).toBeNull();
    expect(BANK_MATERIALS.some((b) => b.name === bankThemeFallback('ground', 'Worn'))).toBe(true);
  });
});
