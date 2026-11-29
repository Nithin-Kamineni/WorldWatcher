/** Freshwater colours per built-in theme (Phase 3, closing checklist ED2L item 3 for freshwater):
 * Wonderdraft's own `freshwater_color` / `freshwater_outline_color` from
 * Database/Maintainance/assets/editor/wonderdraft/raw/themes/*.wonderdraft_theme, rounded to 4
 * places. Kept beside builtins.ts (keyed by theme id) rather than inside each ThemeDef so the theme
 * table stays one edit per phase.
 *
 * How Wonderdraft uses them (landmass.shader): the outline colour is mixed in by the river mask's
 * soft rim, and the fill colour over the water that shows through the lake at its alpha - so a
 * theme with fill alpha 0 (Black & White) shows the plain sea texture in its lakes. Pure. */
import type { Rgba } from './types';

export interface FreshwaterThemeColours {
  fill: Rgba;
  outline: Rgba;
}

export const FRESHWATER_THEME_COLOURS: Readonly<Record<string, FreshwaterThemeColours>> = {
  adventure: { fill: [0.5529, 0.7528, 0.7734, 0.3967], outline: [0.0391, 0.0279, 0.0046, 1] },
  'black-white': { fill: [1, 1, 1, 0], outline: [0, 0, 0, 1] },
  eastward: { fill: [0.1597, 0.3555, 0.1995, 0.5481], outline: [0.1758, 0.1154, 0, 1] },
  feudal: { fill: [0.0623, 0.2656, 0.2561, 0.4837], outline: [0.3945, 0.2497, 0.0447, 1] },
  imagination: { fill: [0.6103, 0.7543, 0.7734, 0.5109], outline: [0.1143, 0.1875, 0.16, 1] },
  paper: { fill: [0.1016, 0.072, 0.0103, 0.615], outline: [0.2109, 0.1531, 0.0321, 1] },
  pastel: { fill: [0.2528, 0.8952, 0.9805, 0.3696], outline: [0, 0, 0, 1] },
  terra: { fill: [0.0916, 0.5586, 0.2631, 0.7011], outline: [0.1017, 0.1836, 0.0645, 1] },
  worn: { fill: [0.3109, 0.4766, 0.3445, 0.59], outline: [0.9703, 0.9883, 0.4131, 1] },
};

/** A theme without an entry (a battle theme, the neutral look). */
export const FRESHWATER_DEFAULT: FreshwaterThemeColours = { fill: [0.55, 0.75, 0.77, 0.4], outline: [0.2, 0.18, 0.13, 1] };
