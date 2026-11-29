import { describe, expect, it } from 'vitest';
import { createDocument } from '../document/createDocument';
import { migrate } from '../document/migrate';
import {
  BUILTIN_THEMES,
  COAST_STYLES,
  DEFAULT_ATLAS_THEME,
  GROUND_TEXTURES,
  LOOK_KEYS,
  TEXTURE_FLAT,
  WATER_TEXTURES,
  coastStyleFromWd,
  effectiveThemeId,
  gradeActive,
  lookUniforms,
  parseColour,
  resolveLook,
  sanitizeOverrides,
  themeSwatches,
  toHex,
} from './index';

/** The original theme files, where the (git-ignored) Wonderdraft art is extracted; {} elsewhere. */
const THEME_FILES = import.meta.glob('../../../../../Database/Maintainance/assets/editor/wonderdraft/raw/themes/*.wonderdraft_theme', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

describe('built-in themes', () => {
  it('are the 9 Wonderdraft themes, each resolving to a valid look', () => {
    expect(BUILTIN_THEMES.map((t) => t.name)).toEqual(['Adventure', 'Black & White', 'Eastward', 'Feudal', 'Imagination', 'Paper', 'Pastel', 'Terra', 'Worn']);
    for (const t of BUILTIN_THEMES) {
      const look = resolveLook(t.id, {});
      // Every value of the resolved look survives its own sanitizer unchanged: in range, valid.
      expect(sanitizeOverrides(look)).toEqual(look);
      expect(LOOK_KEYS.every((k) => look[k] !== undefined)).toBe(true);
      expect(WATER_TEXTURES).toContain(look.waterTexture);
      expect(GROUND_TEXTURES).toContain(look.groundTexture);
      expect(TEXTURE_FLAT.water[look.waterTexture]).toBeDefined();
      expect(TEXTURE_FLAT.ground[look.groundTexture]).toBeDefined();
      for (const c of [...t.groundColours, ...t.waterColours, t.coastlineColour, t.outlineColour]) {
        expect(c).toHaveLength(4);
        for (const v of c) expect(v >= 0 && v <= 1).toBe(true);
      }
      expect(Math.abs(t.waterHue)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(t.waterSaturation)).toBeLessThanOrEqual(1);
      expect(Math.abs(t.waterValue)).toBeLessThanOrEqual(1);
      expect(t.vignetteStrength >= 0 && t.vignetteStrength <= 1).toBe(true);
      expect(themeSwatches(t)).toHaveLength(4);
      const u = lookUniforms(look);
      expect(u.style).toBeGreaterThanOrEqual(0);
      expect(u.gradeStops).toHaveLength(16);
      expect(u.fxWorld).toBeGreaterThan(0);
    }
  });

  it('match the theme files they were converted from (where the art is extracted)', () => {
    const files = Object.entries(THEME_FILES);
    if (!files.length) return; // the WD art is git-ignored
    expect(files).toHaveLength(BUILTIN_THEMES.length);
    for (const [path, text] of files) {
      const raw = JSON.parse(text) as Record<string, unknown>;
      const name = decodeURIComponent(path.split('/').pop()!.replace('.wonderdraft_theme', ''));
      const t = BUILTIN_THEMES.find((x) => x.name === name)!;
      expect(t).toBeDefined();
      expect(t.waterTexture).toBe(raw.water_texture);
      expect(t.groundTexture).toBe(raw.ground_texture);
      expect(t.coastlineStyle).toBe(raw.coastline_style);
      expect(t.coastalFxDistance).toBeCloseTo(raw.coastal_fx_distance as number, 3);
      expect(t.vignetteStrength).toBeCloseTo(raw.vignette_strength as number, 3);
      const wd = (raw.coastline_color as string).split(',').map(Number);
      t.coastlineColour.forEach((v, i) => expect(v).toBeCloseTo(wd[i], 3));
    }
  });
});

describe('coastline style ints', () => {
  it('map Wonderdraft coastline_mode 0..6 onto our styles', () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(coastStyleFromWd)).toEqual(['solid', 'solid', 'glow', 'ring', 'ripple', 'hatch', 'dashes']);
    expect(coastStyleFromWd(9)).toBe('hatch'); // >= 5 is a pattern in landmass.shader
    expect(coastStyleFromWd(-1)).toBe('none');
  });

  it('give each theme the style its file names (Adventure = hatch, the new-map default)', () => {
    const byId = Object.fromEntries(BUILTIN_THEMES.map((t) => [t.id, resolveLook(t.id, {}).coastStyle]));
    expect(byId).toEqual({ adventure: 'hatch', 'black-white': 'ring', eastward: 'solid', feudal: 'ring', imagination: 'dashes', paper: 'solid', pastel: 'glow', terra: 'glow', worn: 'ring' });
    expect(COAST_STYLES.indexOf('hatch')).toBe(lookUniforms(resolveLook('adventure', {})).style);
  });
});

describe('theme resolution and overrides', () => {
  it('a new atlas map is Adventure; older "default" documents read as Adventure too', () => {
    expect(createDocument({ mode: 'atlas', width: 1024, height: 1024 }).themeId).toBe(DEFAULT_ATLAS_THEME);
    expect(effectiveThemeId('default', 'atlas')).toBe('adventure');
    expect(effectiveThemeId('worn', 'atlas')).toBe('worn');
    const old = migrate({ ...createDocument({ mode: 'atlas', width: 1024, height: 1024 }), themeId: 'default' });
    expect(resolveLook(old.themeId, old.themeOverrides, old.mode).coastStyle).toBe('hatch');
  });

  it('a battlemap has no theme yet: no vignette, no grade', () => {
    const look = resolveLook('default', {}, 'battlemap');
    expect(look.vignette).toBe(0);
    expect(gradeActive(look)).toBe(false);
  });

  it('overrides win over the theme, are clamped, and junk is dropped', () => {
    const look = resolveLook('adventure', {
      vignette: 5,
      coastStyle: 'ring',
      coastColour: '#ff0000',
      outlineWidth: -3,
      waterSeed: 12.7,
      waterTexture: 'Lava',
      gradeStops: ['#000', '#fff'],
      bogus: 1,
      glow: 'lots',
    });
    expect(look.vignette).toBe(1);
    expect(look.coastStyle).toBe('ring');
    expect(look.coastColour).toBe('#ff0000ff');
    expect(look.outlineWidth).toBe(0);
    expect(look.waterSeed).toBe(13);
    expect(look.waterTexture).toBe('Paper'); // unknown texture -> the theme's
    expect(look.gradeStops).toEqual(['#000000', '#ffffff']);
    expect(look.glow).toBe(resolveLook('adventure', {}).glow);
    expect(sanitizeOverrides({ bogus: 1 })).toEqual({});
    expect(sanitizeOverrides(null)).toEqual({});
    expect(sanitizeOverrides({ gradeStops: ['#000'] })).toEqual({});
  });

  it('a live preview layers over the stored overrides without touching them', () => {
    const stored = { vignette: 0.2 };
    const look = resolveLook('adventure', stored, 'atlas', { vignette: 0.9, paper: 0.5 });
    expect(look.vignette).toBe(0.9);
    expect(look.paper).toBe(0.5);
    expect(stored).toEqual({ vignette: 0.2 });
  });

  it('colours round-trip through hex', () => {
    expect(parseColour('#336699')).toEqual([0.2, 0.4, 0.6, 1]);
    expect(parseColour('#33669980')![3]).toBeCloseTo(0.502, 3);
    expect(parseColour('red')).toBeNull();
    expect(toHex([0.2, 0.4, 0.6, 0.5], true)).toBe('#33669980');
    expect(toHex([2, -1, 0.5, 1])).toBe('#ff0080');
  });

  it('packs grade stops into 4 RGBA slots, repeating the last', () => {
    const u = lookUniforms(resolveLook('adventure', { gradeStops: ['#000000', '#ff0000', '#ffffff'] }));
    expect(u.gradeCount).toBe(3);
    expect([...u.gradeStops.slice(12, 16)]).toEqual([1, 1, 1, 1]);
    expect([...u.gradeStops.slice(4, 8)]).toEqual([1, 0, 0, 1]);
  });
});
