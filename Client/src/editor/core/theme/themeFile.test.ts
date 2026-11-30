import { describe, expect, it } from 'vitest';
import { createDocument } from '../document/createDocument';
import { migrate } from '../document/migrate';
import { builtinThemeFile, decodeThemeFile, encodeThemeFile, GROUP_KEYS, themeApplyChanges, themeFileName, themeFromDocument, THEME_FILE_FORMAT, wdColour } from './themeFile';
import { normalizeThemeExtras } from './themeExtras';
import { resolveLook } from './resolve';

const WD_ADVENTURE = {
  water_texture: 'Paper',
  ground_texture: 'Feudal',
  water_hue: 0.02,
  water_saturation: -0.08,
  water_value: 0.01,
  vignette_strength: 0.54,
  coastal_fx_distance: 22.96,
  coastline_style: 5,
  coastline_color: '0.613098,0.765625,0.719152,0.733686',
  landmass_outline_color: '0.242188,0.217191,0.15799,1',
  landmass_outline_blend: 1.3,
  freshwater_color: '0.552887,0.752761,0.773438,0.396706',
  freshwater_outline_color: '0.039063,0.027906,0.004578,1',
  ground_colors: ['0.902344,0.818217,0.673233,1', '0.847656,0.709726,0.562897,1'],
  water_colors: ['0.569641,0.796875,0.722314,1'],
  path_color: '0.296875,0.193991,0.10321,1',
  label_presets: {
    Town: { font_name: 'IM FELL DW Pica', font_size: 28, font_color: '0.242188,0.208817,0.120148,1', font_outline_width: 3, font_outline_color: '0.839844,0.794094,0.672531,0.63498' },
  },
};

describe('theme files', () => {
  it('round-trips a theme through the file format', () => {
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    doc.themeId = 'feudal';
    doc.themeOverrides = { vignette: 0.3, coastColour: '#11223344', nonsense: 5 };
    const t = themeFromDocument({ ...doc, themeExtras: { pathColour: '#123456' } }, '  Misty Isles ');
    expect(t.name).toBe('Misty Isles');
    expect(t.look).toEqual({ coastColour: '#11223344', vignette: 0.3 });
    const text = encodeThemeFile(t);
    expect(JSON.parse(text).format).toBe(THEME_FILE_FORMAT);
    const back = decodeThemeFile(text);
    expect(back.warnings).toEqual([]);
    expect(back.source).toBe('worldwatcher');
    expect(back.theme).toEqual(t);
    expect(encodeThemeFile(back.theme)).toBe(text);
  });

  it('tolerates legacy and garbage input, and refuses what is not a theme', () => {
    expect(() => decodeThemeFile('not json')).toThrow(/JSON/);
    expect(() => decodeThemeFile('[1,2]')).toThrow();
    expect(() => decodeThemeFile({ hello: 1 })).toThrow();
    const r = decodeThemeFile({ format: THEME_FILE_FORMAT, version: 9, baseThemeId: 'gone', look: { vignette: 2, waterTexture: 'Nope', paper: 0.4 }, palettes: { ground: ['#fff', 'red'], water: 3 }, labelPresets: 'x' }, 'Fallback');
    expect(r.theme.name).toBe('Fallback');
    expect(r.theme.baseThemeId).toBe('adventure');
    // Numbers clamp, unknown enum values drop.
    expect(r.theme.look).toEqual({ vignette: 1, paper: 0.4 });
    expect(r.theme.palettes).toEqual({ ground: ['#ffffff'], water: [] });
    expect(r.warnings.join(' ')).toMatch(/newer version/);
    expect(r.warnings.join(' ')).toMatch(/Unknown base theme/);
    expect(r.warnings.join(' ')).toMatch(/waterTexture/);
    // No format marker but a look: read anyway, with a warning.
    expect(decodeThemeFile({ look: { vignette: 0.2 } }).warnings[0]).toMatch(/format/);
  });

  it('imports a Wonderdraft theme onto the closest built-in', () => {
    expect(wdColour('1,0.5,0,0.25')).toEqual([1, 0.5, 0, 0.25]);
    expect(wdColour('nope')).toBeNull();
    const r = decodeThemeFile(JSON.stringify(WD_ADVENTURE), 'Adventure copy');
    expect(r.source).toBe('wonderdraft');
    expect(r.theme.baseThemeId).toBe('adventure');
    // It IS Adventure (bar the trimmed palettes), so almost nothing differs from the base.
    const look = resolveLook(r.theme.baseThemeId, r.theme.look);
    expect(look.coastStyle).toBe('hatch');
    expect(look.waterTexture).toBe('Paper');
    expect(r.theme.palettes?.ground).toEqual(['#e6d1ac', '#d8b590']);
    expect(r.theme.paths?.colour).toBe('#4c311a');
    expect(r.theme.labelPresets?.[0]).toMatchObject({ id: 'town', name: 'Town', size: 28 });
    // A different water texture shifts the base or becomes an override.
    const other = decodeThemeFile({ ...WD_ADVENTURE, water_texture: 'Worn', ground_texture: 'Worn', coastline_style: 2 });
    expect(resolveLook(other.theme.baseThemeId, other.theme.look).waterTexture).toBe('Worn');
    expect(resolveLook(other.theme.baseThemeId, other.theme.look).coastStyle).toBe('glow');
  });

  it('applies all groups as a theme switch, some groups as overrides', () => {
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    doc.themeOverrides = { vignette: 0.9 };
    const t = { ...builtinThemeFile('feudal')!, look: { coastColour: '#ff000080' } };
    const all = themeApplyChanges(doc, t);
    expect(all.find((c) => c.path[0] === 'themeId')?.value).toBe('feudal');
    expect(all.find((c) => c.path[0] === 'themeOverrides')?.value).toEqual({ coastColour: '#ff000080' });
    expect(all.some((c) => c.path[0] === 'themeExtras')).toBe(true);
    expect(all.some((c) => c.path[0] === 'labelPresets')).toBe(true);

    const some = themeApplyChanges(doc, t, ['water', 'coast']);
    expect(some.some((c) => c.path[0] === 'themeId')).toBe(false);
    const over = some.find((c) => c.path[0] === 'themeOverrides')!.value as Record<string, unknown>;
    const feudal = resolveLook('feudal', { coastColour: '#ff000080' });
    for (const k of [...GROUP_KEYS.water, ...GROUP_KEYS.coast]) expect(over[k]).toEqual(feudal[k]);
    // The map's own override outside the chosen groups stays; ground keys are untouched.
    expect(over.vignette).toBe(0.9);
    expect(over.groundTexture).toBeUndefined();
    expect(themeApplyChanges(doc, t, [])).toEqual([]);
  });

  it('keeps theme extras through migrate and drops garbage', () => {
    expect(normalizeThemeExtras({ palettes: { ground: ['#abc'], water: [] }, pathColour: 'zz' })).toEqual({ palettes: { ground: ['#aabbcc'], water: [] } });
    expect(normalizeThemeExtras('x')).toBeUndefined();
    const doc = createDocument({ mode: 'atlas', width: 2048, height: 1024 });
    const m = migrate({ ...doc, themeExtras: { pathColour: '#102030' } } as unknown);
    expect(m.themeExtras).toEqual({ pathColour: '#102030' });
    expect(themeFileName('a/b')).toBe('a b.wwtheme.json');
  });
});
