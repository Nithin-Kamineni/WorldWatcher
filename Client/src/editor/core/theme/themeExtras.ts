/** Per-map theme values the look has no key for (Phase 9 theme manager): the painter palettes
 * and the default colour of new atlas paths, `doc.themeExtras`. Written by a theme apply
 * (themeFile.ts `themeApplyChanges`, one `editor.patch`), read by paint/colourPalette.ts and
 * vector/pathActions.ts. Omitted = the theme's own. Pure; kept apart from themeFile.ts so
 * document/migrate.ts can import it without the theme file's dependencies. */
import { parseColour, toHex } from './resolve';

export interface ThemePalettes {
  ground: string[];
  water: string[];
}

export interface ThemeExtras {
  palettes?: ThemePalettes;
  pathColour?: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

export function hexList(raw: unknown, max = 16): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    const c = parseColour(v);
    if (c && out.length < max) out.push(toHex(c));
  }
  return out;
}

/** Valid palettes and path colour only; undefined when nothing is left. */
export function normalizeThemeExtras(raw: unknown): ThemeExtras | undefined {
  if (!isObj(raw)) return undefined;
  const out: ThemeExtras = {};
  if (isObj(raw.palettes)) {
    const ground = hexList(raw.palettes.ground);
    const water = hexList(raw.palettes.water);
    if (ground.length || water.length) out.palettes = { ground, water };
  }
  const c = parseColour(raw.pathColour);
  if (c) out.pathColour = toHex(c);
  return out.palettes || out.pathColour ? out : undefined;
}
