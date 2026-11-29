import { describe, expect, it } from 'vitest';
import { BANK_FONTS, FONT_STYLE_CLASSES, WD_FONT_STYLES } from './bankFonts';
import { ALL_FONT_FAMILIES, DEFAULT_FONT, FONT_FAMILIES, FONT_INFO, canonicalFamily, fontGroup, fontId, fontStyleClass, resolveFamily } from './fonts';

describe('asset bank fonts (Phase 8)', () => {
  it('lists Wonderdraft first, then the bank, with unique ids and no duplicates of WD fonts', () => {
    expect(ALL_FONT_FAMILIES.slice(0, FONT_FAMILIES.length)).toEqual([...FONT_FAMILIES]);
    expect(ALL_FONT_FAMILIES.length).toBe(FONT_FAMILIES.length + BANK_FONTS.length);
    expect(BANK_FONTS.length).toBeGreaterThanOrEqual(35);
    const ids = ALL_FONT_FAMILIES.map(fontId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(DEFAULT_FONT).toBe('IM Fell DW Pica');
  });

  it('gives every font a group and a valid style class', () => {
    for (const f of FONT_INFO) {
      expect(FONT_STYLE_CLASSES).toContain(f.styleClass);
      expect(f.group).toBe((FONT_FAMILIES as readonly string[]).includes(f.family) ? 'wonderdraft' : 'bank');
    }
    for (const f of FONT_FAMILIES) expect(WD_FONT_STYLES[f]).toBeDefined();
    // Every class is represented, so "closest style" substitution always has a candidate.
    for (const c of FONT_STYLE_CLASSES) expect(FONT_INFO.some((f) => f.styleClass === c)).toBe(true);
    expect(fontStyleClass('unifrakturmaguntia')).toBe('blackletter');
    expect(fontGroup('Great Vibes')).toBe('bank');
    expect(fontGroup('Aladin')).toBe('wonderdraft');
  });

  it('resolves bank families by any spelling, longest prefix first', () => {
    expect(canonicalFamily('cormorant garamond')).toBe('Cormorant Garamond');
    expect(canonicalFamily('EB-Garamond Bold')).toBe('EB Garamond');
    // 'Cinzel Decorative Bold' must stay Wonderdraft's Cinzel Decorative, not the bank's Cinzel.
    expect(canonicalFamily('Cinzel Decorative Bold')).toBe('Cinzel Decorative');
    expect(canonicalFamily('Cinzel Bold')).toBe('Cinzel');
    expect(canonicalFamily('Almendra Display')).toBe('Almendra Display');
    expect(canonicalFamily('Almendra SC')).toBe('Almendra');
    // A prefix only counts at a word boundary.
    expect(resolveFamily('Latoya')).toBeNull();
    expect(canonicalFamily('Comic Sans')).toBe(DEFAULT_FONT);
    expect(resolveFamily('Gentium Book Basic Bold')).toBe('Gentium Book Basic');
  });
});
